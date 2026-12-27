import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { PipelineJobSnapshot, PipelineRunRequest, PipelineTaskId } from "./types.js";

const MAX_LOG_LINES = 500;
const MAX_JOBS_KEPT = 24;

interface PipelineJobInternal extends PipelineJobSnapshot {
  proc: ChildProcess | null;
  donePromise: Promise<PipelineJobSnapshot>;
}

type PipelineEmitter = (type: string, data: unknown) => void;

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function resolveProjectPython(projectRoot: string): string | null {
  const candidates =
    process.platform === "win32"
      ? [
          path.join(projectRoot, "venv", "Scripts", "python.exe"),
          path.join(projectRoot, ".venv", "Scripts", "python.exe"),
        ]
      : [
          path.join(projectRoot, "venv", "bin", "python"),
          path.join(projectRoot, ".venv", "bin", "python"),
        ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return process.platform === "win32" ? "python" : "python3";
}

function buildCommand(
  projectRoot: string,
  req: PipelineRunRequest,
): { ok: true; label: string; exe: string; args: string[] } | { ok: false; error: string } {
  const py = resolveProjectPython(projectRoot);
  if (!py) return { ok: false, error: "未找到可用的 Python 解释器（请先创建项目 venv）" };

  const rel = (...parts: string[]) => path.join(projectRoot, ...parts);
  const ensureScript = (scriptRel: string) => {
    const full = path.join(projectRoot, scriptRel);
    if (!fs.existsSync(full)) return `项目缺少脚本：${scriptRel}`;
    return null;
  };

  const qPy = rel("tools", "q.py");

  switch (req.taskId) {
    case "doctor": {
      const miss = ensureScript("tools/doctor.py");
      if (miss) return { ok: false, error: miss };
      return { ok: true, label: "环境体检 (tools/doctor.py)", exe: py, args: [rel("tools", "doctor.py")] };
    }
    case "check_area": {
      const area = String(req.area || "").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
      if (!area) return { ok: false, error: "请指定合法的区域名称（例如 SHELL / LIGHT）" };
      const miss = ensureScript("tools/q.py") || ensureScript("core/check.py");
      if (miss) return { ok: false, error: miss };
      return {
        ok: true,
        label: `零 GPU 体检 · ${area}`,
        exe: py,
        args: [qPy, "cpu", "--", "blender", "-b", "-Y", "--factory-startup", "--python", rel("core", "check.py"), "--", area],
      };
    }
    case "greybox": {
      const miss = ensureScript("tools/q.py") || ensureScript("core/assemble.py");
      if (miss) return { ok: false, error: miss };
      const frames = (req.frames || "1,120,240,360").replace(/[^0-9,]/g, "") || "1,120,240,360";
      const spp = Math.max(8, Math.min(128, Number(req.spp || 24)));
      const scale = Math.max(25, Math.min(100, Number(req.scale || 50)));
      return {
        ok: true,
        label: `合帧静帧渲染 (${frames} @ ${scale}%/${spp}spp)`,
        exe: py,
        args: [
          qPy,
          "gpu",
          "--",
          "blender",
          "-b",
          "-Y",
          "--factory-startup",
          "--python",
          rel("core", "assemble.py"),
          "--",
          "--frames",
          frames,
          "--scale",
          String(scale),
          "--spp",
          String(spp),
          "--out",
          "stills/greybox",
        ],
      };
    }
    case "greybox_previs": {
      const miss =
        ensureScript("tools/q.py") ||
        ensureScript("core/assemble.py") ||
        ensureScript("post/encode.py");
      if (miss) return { ok: false, error: miss };
      const spp = Math.max(4, Math.min(32, Number(req.spp || 8)));
      const scale = Math.max(20, Math.min(75, Number(req.scale || 35)));
      const step = req.step ? Math.max(1, Math.min(20, Math.round(Number(req.step)))) : 0;
      const pyRunner = [
        "import json, shutil, subprocess, sys",
        "from pathlib import Path",
        "root = Path.cwd()",
        "cfg = json.loads((root / 'config.json').read_text(encoding='utf-8')) if (root / 'config.json').is_file() else {}",
        "film = cfg.get('film', {})",
        "total = max(1, int(film.get('frames', 450)))",
        "fps = max(1, int(film.get('fps', 30)))",
        `step_in = ${step}`,
        "step = step_in if step_in > 0 else max(1, round(total / 120))",
        "frames = list(range(1, total + 1, step))",
        "if frames[-1] != total: frames.append(total)",
        "out_raw = root / 'stills' / 'greybox_previs'",
        "out_seq = root / 'stills' / 'greybox_previs_seq'",
        "shutil.rmtree(out_raw, ignore_errors=True)",
        "shutil.rmtree(out_seq, ignore_errors=True)",
        "out_raw.mkdir(parents=True, exist_ok=True)",
        "out_seq.mkdir(parents=True, exist_ok=True)",
        "f_arg = ','.join(str(f) for f in frames)",
        `print(f'[greybox_previs] Rendering {len(frames)} clay frames (step={step}, scale=${scale}%, spp=${spp})...', flush=True)`,
        `rc = subprocess.run([sys.executable, 'tools/q.py', 'gpu', '--', 'blender', '-b', '-Y', '--factory-startup', '--python', 'core/assemble.py', '--', '--clay', '--frames', f_arg, '--scale', '${scale}', '--spp', '${spp}', '--out', 'stills/greybox_previs']).returncode`,
        "if rc != 0: sys.exit(rc)",
        "imgs = sorted(p for p in out_raw.iterdir() if p.is_file() and p.suffix.lower() in ('.jpg', '.jpeg', '.png'))",
        "if not imgs: print('ERROR: no greybox_previs frames rendered', file=sys.stderr); sys.exit(1)",
        "for i, src in enumerate(imgs, 1): shutil.copy2(src, out_seq / f'f{i:04d}{src.suffix.lower()}')",
        "eff_fps = max(4, round(fps / step))",
        "rc2 = subprocess.run([sys.executable, 'post/encode.py', '--frames-dir', 'stills/greybox_previs_seq', '--fps', str(eff_fps), '--out', 'stills/greybox_previs.mp4', '--preview']).returncode",
        "if rc2 != 0: sys.exit(rc2)",
        "print(f'[greybox_previs] Ready: stills/greybox_previs.mp4 ({len(imgs)} frames @ {eff_fps}fps)', flush=True)",
      ].join("\n");
      return {
        ok: true,
        label: `动态灰盒预演 MP4 (--clay ${scale}%/${spp}spp)`,
        exe: py,
        args: ["-c", pyRunner],
      };
    }
    case "clash": {
      const miss = ensureScript("tools/q.py") || ensureScript("core/clash.py");
      if (miss) return { ok: false, error: miss };
      const frames = (req.frames || "1,120,240,360").replace(/[^0-9,]/g, "");
      const extra = frames ? ["--frames", frames] : [];
      return {
        ok: true,
        label: "跨区穿模与视距校验 (core/clash.py)",
        exe: py,
        args: [
          qPy,
          "cpu",
          "--",
          "blender",
          "-b",
          "-Y",
          "--factory-startup",
          "--python",
          rel("core", "clash.py"),
          "--",
          ...extra,
        ],
      };
    }
    case "freeze": {
      const miss = ensureScript("render/freeze.py");
      if (miss) return { ok: false, error: miss };
      const tag = (req.tag || `v_${new Date().toISOString().slice(5, 16).replace(/[-:T]/g, "")}`).replace(
        /[^A-Za-z0-9_-]/g,
        "",
      );
      const args = [rel("render", "freeze.py"), tag];
      if (req.allowGrey) args.push("--allow-grey");
      return { ok: true, label: `冻结不可变快照 (${tag})`, exe: py, args };
    }
    case "batch_test": {
      const miss = ensureScript("render/batch.py");
      if (miss) return { ok: false, error: miss };
      return {
        ok: true,
        label: "批渲冒烟测试 (render/batch.py test)",
        exe: py,
        args: [rel("render", "batch.py"), "test"],
      };
    }
    case "batch_run": {
      const miss = ensureScript("render/batch.py");
      if (miss) return { ok: false, error: miss };
      if (!fs.existsSync(path.join(projectRoot, "render", "APPROVED"))) {
        return {
          ok: false,
          error: "批渲门禁未放行：缺少 render/APPROVED，请先在控制台点击「批准批渲」",
        };
      }
      const spp = Math.max(16, Math.min(256, Number(req.spp || 32)));
      const scale = Math.max(50, Math.min(100, Number(req.scale || 100)));
      return {
        ok: true,
        label: `全片批渲 EXR (${scale}% / ${spp}spp)`,
        exe: py,
        args: [rel("render", "batch.py"), "run", "--exr", "--spp", String(spp), "--scale", String(scale)],
      };
    }
    case "develop": {
      const miss = ensureScript("post/still.py");
      if (miss) return { ok: false, error: miss };
      if (!fs.existsSync(path.join(projectRoot, "render", "frames_exr"))) {
        return { ok: false, error: "缺少 render/frames_exr 目录，请先完成 EXR 渲染" };
      }
      return {
        ok: true,
        label: "人眼光学洗片 (post/still.py)",
        exe: py,
        args: [rel("post", "still.py"), "render/frames_exr", "--out", "render/developed", "--ext", "png"],
      };
    }
    case "audio_check": {
      const miss = ensureScript("audio/check.py");
      if (miss) return { ok: false, error: miss };
      if (!fs.existsSync(path.join(projectRoot, "audio", "mix.wav"))) {
        return { ok: false, error: "缺少 audio/mix.wav，请先由声音设计导出混音母带" };
      }
      return {
        ok: true,
        label: "音频盲审与频谱生成 (audio/check.py)",
        exe: py,
        args: [rel("audio", "check.py"), "audio/mix.wav", "--spec", "audio/mix_spec.png"],
      };
    }
    case "encode": {
      const miss = ensureScript("post/encode.py");
      if (miss) return { ok: false, error: miss };
      if (!fs.existsSync(path.join(projectRoot, "render", "developed"))) {
        return { ok: false, error: "缺少 render/developed 洗片帧目录" };
      }
      const outName = (req.outName || "final_cut.mp4").replace(/[^A-Za-z0-9._-]/g, "");
      const outRel = `render/${outName.endsWith(".mp4") ? outName : `${outName}.mp4`}`;
      const encodeScript = rel("post", "encode.py");
      const args = [encodeScript, "--frames-dir", "render/developed", "--out", outRel];
      if (fs.existsSync(path.join(projectRoot, "audio", "mix.wav"))) {
        args.push("--audio", "audio/mix.wav");
      }
      if (req.preview) {
        args.push("--preview");
      } else {
        try {
          if (fs.readFileSync(encodeScript, "utf-8").includes("--web-copy")) {
            args.push("--web-copy");
          }
        } catch {
          // ignore read check
        }
      }
      return { ok: true, label: `FFmpeg 压制成片 (${outRel})`, exe: py, args };
    }
    default: {
      const neverTask: never = req.taskId;
      return { ok: false, error: `未知管线任务：${String(neverTask)}` };
    }
  }
}

export class CinemaPipelineRunner {
  private jobs = new Map<string, PipelineJobInternal>();
  private emit: PipelineEmitter;
  private getProjectRoot: () => string;

  constructor(getProjectRoot: () => string, emit: PipelineEmitter) {
    this.getProjectRoot = getProjectRoot;
    this.emit = emit;
  }

  private toSnapshot(job: PipelineJobInternal): PipelineJobSnapshot {
    return {
      id: job.id,
      taskId: job.taskId,
      label: job.label,
      commandDisplay: job.commandDisplay,
      status: job.status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      exitCode: job.exitCode,
      logLines: [...job.logLines],
    };
  }

  public listJobs(): PipelineJobSnapshot[] {
    return Array.from(this.jobs.values())
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, MAX_JOBS_KEPT)
      .map((j) => this.toSnapshot(j));
  }

  public getJob(jobId: string): PipelineJobSnapshot | null {
    const j = this.jobs.get(jobId);
    return j ? this.toSnapshot(j) : null;
  }

  public startJob(
    req: PipelineRunRequest,
    onLine?: (line: string) => void,
  ): { ok: true; job: PipelineJobSnapshot; wait: Promise<PipelineJobSnapshot> } | { ok: false; error: string } {
    const projectRoot = this.getProjectRoot();
    if (!fs.existsSync(projectRoot)) {
      return { ok: false, error: `项目目录不存在：${projectRoot}` };
    }

    const built = buildCommand(projectRoot, req);
    if (!built.ok) return built;

    const id = uid("job");
    const commandDisplay = [path.basename(built.exe), ...built.args.map((a) => a.replace(projectRoot + path.sep, ""))].join(" ");

    let resolveDone!: (snap: PipelineJobSnapshot) => void;
    const donePromise = new Promise<PipelineJobSnapshot>((r) => {
      resolveDone = r;
    });

    const job: PipelineJobInternal = {
      id,
      taskId: req.taskId,
      label: built.label,
      commandDisplay,
      status: "running",
      startedAt: Date.now(),
      finishedAt: null,
      exitCode: null,
      logLines: [`$ ${commandDisplay}`],
      proc: null,
      donePromise,
    };

    this.jobs.set(id, job);
    // Prune oldest finished jobs
    if (this.jobs.size > MAX_JOBS_KEPT) {
      const sorted = Array.from(this.jobs.values()).sort((a, b) => a.startedAt - b.startedAt);
      for (const old of sorted) {
        if (this.jobs.size <= MAX_JOBS_KEPT) break;
        if (old.status !== "running") this.jobs.delete(old.id);
      }
    }

    const pushLine = (rawLine: string) => {
      const line = rawLine.replace(/\r$/, "");
      if (!line) return;
      job.logLines.push(line);
      if (job.logLines.length > MAX_LOG_LINES) job.logLines.shift();
      this.emit("pipeline_log", { jobId: job.id, taskId: job.taskId, line, ts: Date.now() });
      onLine?.(line);
    };

    const child = spawn(built.exe, built.args, {
      cwd: projectRoot,
      env: { ...process.env, PYTHONUTF8: "1", PYTHONUNBUFFERED: "1" },
      windowsHide: true,
    });
    job.proc = child;
    this.emit("pipeline_job", this.toSnapshot(job));

    let outBuf = "";
    let errBuf = "";
    const flushLines = (chunk: string, isErr: boolean) => {
      if (isErr) errBuf += chunk;
      else outBuf += chunk;
      const buf = isErr ? errBuf : outBuf;
      const parts = buf.split(/\n/);
      const tail = parts.pop() || "";
      if (isErr) errBuf = tail;
      else outBuf = tail;
      for (const line of parts) pushLine(line);
    };

    child.stdout?.on("data", (d: Buffer) => flushLines(d.toString("utf-8"), false));
    child.stderr?.on("data", (d: Buffer) => flushLines(d.toString("utf-8"), true));

    child.on("error", (err) => {
      pushLine(`[spawn error] ${err.message}`);
      job.status = "error";
      job.exitCode = -1;
      job.finishedAt = Date.now();
      job.proc = null;
      const snap = this.toSnapshot(job);
      this.emit("pipeline_job", snap);
      this.emit("state_dirty", { source: "pipeline", taskId: job.taskId });
      resolveDone(snap);
    });

    child.on("close", (code) => {
      if (outBuf.trim()) pushLine(outBuf);
      if (errBuf.trim()) pushLine(errBuf);
      job.exitCode = code ?? 0;
      if (job.status === "running") {
        job.status = job.exitCode === 0 ? "done" : "error";
      }
      job.finishedAt = Date.now();
      job.proc = null;
      const snap = this.toSnapshot(job);
      this.emit("pipeline_job", snap);
      this.emit("state_dirty", { source: "pipeline", taskId: job.taskId, exitCode: job.exitCode });
      resolveDone(snap);
    });

    return { ok: true, job: this.toSnapshot(job), wait: donePromise };
  }

  public killJob(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job || !job.proc || job.status !== "running") return false;
    job.status = "killed";
    job.logLines.push("[operator] 已中止该管线任务");
    try {
      job.proc.kill();
    } catch {
      // ignore
    }
    this.emit("pipeline_job", this.toSnapshot(job));
    return true;
  }

  public dispose(): void {
    for (const job of this.jobs.values()) {
      if (job.proc && job.status === "running") {
        try {
          job.proc.kill();
        } catch {
          // ignore
        }
      }
    }
  }
}

export const PIPELINE_TASK_CATALOG: { id: PipelineTaskId; label: string; description: string }[] = [
  { id: "doctor", label: "环境体检", description: "运行 tools/doctor.py 检查 GPU/Blender/FFmpeg/Python" },
  { id: "greybox", label: "合帧静帧", description: "通过 q.py gpu 运行 core/assemble.py 渲染关键帧预览" },
  { id: "greybox_previs", label: "动态灰盒 MP4", description: "Phase 2 低清白模采样序列并压制 stills/greybox_previs.mp4 供人工审批" },
  { id: "clash", label: "穿模检查", description: "零 GPU 跨区 BVH 穿模与相机视距校验 (core/clash.py)" },
  { id: "audio_check", label: "音频盲审", description: "校验 audio/mix.wav 响度并生成 STFT 频谱图" },
  { id: "freeze", label: "冻结快照", description: "锁定全部资产为不可变快照 (render/freeze.py)" },
  { id: "batch_test", label: "批渲冒烟", description: "渲染少量测试帧验证批渲链路 (render/batch.py test)" },
  { id: "batch_run", label: "全片 EXR", description: "需先批准 render/APPROVED，启动全片半浮点 EXR 渲染" },
  { id: "develop", label: "光学洗片", description: "对 render/frames_exr 运行人眼光学洗片 (post/still.py)" },
  { id: "encode", label: "FFmpeg 压片", description: "封装洗片帧与音轨为 BT.709 H.264 MP4 成片" },
];
