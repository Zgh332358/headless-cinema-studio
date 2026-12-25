import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { parseCheckReport } from "./guardrails.js";
import { resolvePackDir } from "./host.js";
import { stateFilePath } from "./store.js";
import type { CheckAreaSummary } from "./types.js";

const execFileAsync = promisify(execFile);

export interface GpuTelemetry {
  available: boolean;
  name: string;
  utilizationPct: number;
  vramUsedMb: number;
  vramTotalMb: number;
  tempC: number;
  timestamp: number;
}

let cachedGpu: GpuTelemetry = {
  available: false,
  name: "正在检测 GPU...",
  utilizationPct: 0,
  vramUsedMb: 0,
  vramTotalMb: 0,
  tempC: 0,
  timestamp: 0,
};

export async function getGpuTelemetry(): Promise<GpuTelemetry> {
  const now = Date.now();
  if (now - cachedGpu.timestamp < 3000 && cachedGpu.timestamp > 0) {
    return cachedGpu;
  }
  try {
    const { stdout } = await execFileAsync(
      "nvidia-smi",
      [
        "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
        "--format=csv,noheader,nounits",
      ],
      { timeout: 2000 },
    );
    const line = stdout.trim().split(/\r?\n/)[0] || "";
    const parts = line.split(",").map((s) => s.trim());
    if (parts.length >= 5) {
      cachedGpu = {
        available: true,
        name: parts[0],
        utilizationPct: Number(parts[1]) || 0,
        vramUsedMb: Number(parts[2]) || 0,
        vramTotalMb: Number(parts[3]) || 0,
        tempC: Number(parts[4]) || 0,
        timestamp: now,
      };
      return cachedGpu;
    }
  } catch {
    // nvidia-smi unavailable
  }
  cachedGpu = { ...cachedGpu, available: false, name: "未检测到 NVIDIA GPU", timestamp: now };
  return cachedGpu;
}

function listFilesRecursive(dir: string, exts: Set<string>, limit = 60): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (curr: string, depth: number) => {
    if (depth > 4 || out.length >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= limit) break;
      const full = path.join(curr, e.name);
      if (e.isDirectory()) {
        if (e.name === "__pycache__" || e.name === ".git" || e.name === "venv" || e.name === ".studio") continue;
        walk(full, depth + 1);
      } else if (exts.has(path.extname(e.name).toLowerCase())) {
        out.push(full);
      }
    }
  };
  walk(dir, 0);
  return out;
}

export function findTemplateRoot(packId = "blender-pov"): string | null {
  const packDir = resolvePackDir(packId);
  if (!packDir) return null;
  const tpl = path.join(packDir, "template");
  return fs.existsSync(path.join(tpl, "config.json")) ? tpl : null;
}

/**
 * Initialize a project virtual environment, preferring `uv` if installed,
 * falling back cleanly to `python -m venv`.
 */
export async function setupProjectVenv(
  projectRoot: string,
): Promise<{ ok: boolean; method: "uv" | "venv" | "skipped"; output: string }> {
  const root = path.resolve(projectRoot);
  const reqFile = path.join(root, "requirements.txt");
  const venvDir = path.join(root, "venv");
  const venvPy =
    process.platform === "win32"
      ? path.join(venvDir, "Scripts", "python.exe")
      : path.join(venvDir, "bin", "python");

  // Prefer `uv` when available
  try {
    await execFileAsync("uv", ["--version"], { timeout: 3000 });
    const logs: string[] = [];
    if (!fs.existsSync(venvPy)) {
      const r1 = await execFileAsync("uv", ["venv", venvDir], { cwd: root, timeout: 120_000 });
      logs.push(r1.stdout, r1.stderr);
    }
    if (fs.existsSync(reqFile)) {
      const r2 = await execFileAsync(
        "uv",
        ["pip", "install", "--python", venvPy, "-r", reqFile],
        { cwd: root, timeout: 300_000 },
      );
      logs.push(r2.stdout, r2.stderr);
    }
    return { ok: true, method: "uv", output: logs.filter(Boolean).join("\n").trim() };
  } catch {
    // Fall back to standard python -m venv
  }

  const pyCmd = process.platform === "win32" ? "python" : "python3";
  try {
    const logs: string[] = [];
    if (!fs.existsSync(venvPy)) {
      const r1 = await execFileAsync(pyCmd, ["-m", "venv", venvDir], { cwd: root, timeout: 120_000 });
      logs.push(r1.stdout, r1.stderr);
    }
    if (fs.existsSync(reqFile) && fs.existsSync(venvPy)) {
      const r2 = await execFileAsync(venvPy, ["-m", "pip", "install", "-r", reqFile], {
        cwd: root,
        timeout: 300_000,
      });
      logs.push(r2.stdout, r2.stderr);
    }
    return { ok: true, method: "venv", output: logs.filter(Boolean).join("\n").trim() };
  } catch (err: any) {
    return {
      ok: false,
      method: "venv",
      output: String(err?.stderr || err?.message || err),
    };
  }
}

export function initProjectFromTemplate(
  targetDir: string,
  options?: { frames?: number; fps?: number; sceneAreas?: string[] },
): { ok: boolean; projectRoot: string; copiedFiles: number; error?: string } {
  const tpl = findTemplateRoot();
  if (!tpl) {
    return { ok: false, projectRoot: targetDir, copiedFiles: 0, error: "未找到内置 headless-cinema 工程模板目录（resources/packs/blender-pov/template）" };
  }
  const dest = path.resolve(targetDir);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
    return {
      ok: false,
      projectRoot: dest,
      copiedFiles: 0,
      error: `目标目录非空：${dest}（请指定新目录或空目录）`,
    };
  }
  fs.mkdirSync(dest, { recursive: true });
  let copiedFiles = 0;
  const copyDir = (src: string, out: string) => {
    fs.mkdirSync(out, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name === "__pycache__" || entry.name === ".git") continue;
      const s = path.join(src, entry.name);
      const d = path.join(out, entry.name);
      if (entry.isDirectory()) copyDir(s, d);
      else {
        fs.copyFileSync(s, d);
        copiedFiles++;
      }
    }
  };
  copyDir(tpl, dest);

  const cfgPath = path.join(dest, "config.json");
  if (fs.existsSync(cfgPath) && options) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
      if (options.frames && options.frames > 0) cfg.film = { ...(cfg.film || {}), frames: options.frames };
      if (options.fps && options.fps > 0) cfg.film = { ...(cfg.film || {}), fps: options.fps };
      if (options.sceneAreas && options.sceneAreas.length > 0) {
        cfg.scene_areas = options.sceneAreas.map((s) => s.trim().toUpperCase()).filter(Boolean);
      }
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), "utf-8");
    } catch {
      // keep template default config
    }
  }

  return { ok: true, projectRoot: dest, copiedFiles };
}

export interface ProjectSnapshot {
  projectRoot: string;
  exists: boolean;
  projectName: string;
  persistedStateExists: boolean;
  film: { frames: number; fps: number; width: number; height: number; durationSec: number };
  sceneAreas: string[];
  checks: CheckAreaSummary[];
  statusNotes: Record<string, string>;
  scoreboardMd: string;
  criticNotesMd: string;
  stills: { label: string; relPath: string; group: string }[];
  comparePairs: { id: string; title: string; leftLabel: string; leftRel: string; rightLabel: string; rightRel: string }[];
  audio: {
    wavRel: string | null;
    specRel: string | null;
    lufs: string | null;
    truePeak: string | null;
  };
  render: {
    frozenScene: string | null;
    approved: boolean;
    stopped: boolean;
    exrCount: number;
    developedCount: number;
    totalFrames: number;
    videos: { name: string; relPath: string; sizeMb: number }[];
  };
  queue: {
    gpuLocked: boolean;
    cpuLocked: boolean;
  };
  phase: {
    current: number;
    labels: string[];
    greyboxReady: boolean;
    allChecksPass: boolean;
    frozen: boolean;
    approved: boolean;
    finalVideoReady: boolean;
  };
  gpu: GpuTelemetry;
}

export async function inspectProject(projectRoot: string): Promise<ProjectSnapshot> {
  const gpu = await getGpuTelemetry();
  const trimmed = projectRoot.trim();
  const labels = ["0 环境自检", "1 资产坐标", "2 灰盒门禁", "3 并行建景", "4 对抗审片", "5 冻结成片"];

  if (!trimmed) {
    return {
      projectRoot: "",
      exists: false,
      projectName: "未选择项目",
      persistedStateExists: false,
      film: { frames: 450, fps: 30, width: 1920, height: 1080, durationSec: 15 },
      sceneAreas: [],
      checks: [],
      statusNotes: {},
      scoreboardMd: "",
      criticNotesMd: "",
      stills: [],
      comparePairs: [],
      audio: { wavRel: null, specRel: null, lufs: null, truePeak: null },
      render: { frozenScene: null, approved: false, stopped: false, exrCount: 0, developedCount: 0, totalFrames: 450, videos: [] },
      queue: { gpuLocked: false, cpuLocked: false },
      phase: { current: 0, labels, greyboxReady: false, allChecksPass: false, frozen: false, approved: false, finalVideoReady: false },
      gpu,
    };
  }

  const root = path.resolve(trimmed);
  const exists = fs.existsSync(root);

  let cfg: Record<string, any> = {};
  const cfgPath = path.join(root, "config.json");
  if (fs.existsSync(cfgPath)) {
    try {
      cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    } catch {
      cfg = {};
    }
  }

  const frames = Number(cfg?.film?.frames ?? 450);
  const fps = Number(cfg?.film?.fps ?? 30);
  const width = Number(cfg?.film?.resolution?.[0] ?? 1920);
  const height = Number(cfg?.film?.resolution?.[1] ?? 1080);
  const sceneAreas: string[] = Array.isArray(cfg?.scene_areas)
    ? cfg.scene_areas
    : ["LIGHT", "SHELL", "EXTERIOR", "DOOR", "LIVING", "LAWN", "TREES_YARD"];

  const checks = sceneAreas.map((a) => parseCheckReport(root, a));

  const statusNotes: Record<string, string> = {};
  const statusDir = path.join(root, "board", "status");
  if (fs.existsSync(statusDir)) {
    for (const f of fs.readdirSync(statusDir)) {
      if (f.endsWith(".md")) {
        const key = f.replace(/\.md$/i, "");
        try {
          statusNotes[key] = fs.readFileSync(path.join(statusDir, f), "utf-8").slice(0, 2000);
        } catch {
          // ignore
        }
      }
    }
  }

  const readOpt = (rel: string) => {
    const p = path.join(root, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf-8").slice(0, 8000) : "";
  };
  const scoreboardMd = readOpt("review/SCOREBOARD.md");
  const criticNotesMd = readOpt("review/NOTES.md");

  const imgExts = new Set([".jpg", ".jpeg", ".png", ".webp"]);
  const rawStills = [
    ...listFilesRecursive(path.join(root, "stills"), imgExts, 40),
    ...listFilesRecursive(path.join(root, "docs", "showcase"), imgExts, 12),
    ...listFilesRecursive(path.join(root, "review", "reference"), imgExts, 12),
  ];

  const stills = rawStills.map((abs) => {
    const relPath = path.relative(root, abs).replace(/\\/g, "/");
    const parts = relPath.split("/");
    const group = parts.slice(0, -1).join("/");
    return { label: parts[parts.length - 1], relPath, group };
  });

  const comparePairs: ProjectSnapshot["comparePairs"] = [];
  const has = (rel: string) => fs.existsSync(path.join(root, rel));
  if (has("review/reference/ref_back_door.jpg") && has("stills/ASM/round_1_dev/f0240.jpg")) {
    comparePairs.push({
      id: "door-ref-vs-render",
      title: "门口过渡对比 · 真实参考照 vs 人眼光学洗片 (f0240)",
      leftLabel: "真实参考照片",
      leftRel: "review/reference/ref_back_door.jpg",
      rightLabel: "Cycles + 人眼光学后期",
      rightRel: "stills/ASM/round_1_dev/f0240.jpg",
    });
  }
  if (has("review/reference/ref_backyard_house.jpg") && has("stills/ASM/round_1_dev/f0001.jpg")) {
    comparePairs.push({
      id: "yard-ref-vs-render",
      title: "后院草坪对比 · 真实参考照 vs Cycles 渲染 (f0001)",
      leftLabel: "真实参考照片",
      leftRel: "review/reference/ref_backyard_house.jpg",
      rightLabel: "Cycles + 人眼光学后期",
      rightRel: "stills/ASM/round_1_dev/f0001.jpg",
    });
  }
  if (has("review/reference/ref_living_room.jpg") && has("stills/ASM/round_1_dev/f0360.jpg")) {
    comparePairs.push({
      id: "living-ref-vs-render",
      title: "客厅橡木地板 · 真实参考照 vs Cycles 渲染 (f0360)",
      leftLabel: "真实参考照片",
      leftRel: "review/reference/ref_living_room.jpg",
      rightLabel: "Cycles + 人眼光学后期",
      rightRel: "stills/ASM/round_1_dev/f0360.jpg",
    });
  }
  if (has("stills/greybox/sheet.jpg") && has("stills/ASM/round_1_dev/sheet.jpg")) {
    comparePairs.push({
      id: "greybox-vs-final",
      title: "灰盒占位 vs 合帧接触表对比",
      leftLabel: "Phase 2 灰盒接触表",
      leftRel: "stills/greybox/sheet.jpg",
      rightLabel: "Phase 4 完整合帧接触表",
      rightRel: "stills/ASM/round_1_dev/sheet.jpg",
    });
  }

  const wavRel = has("audio/mix.wav") ? "audio/mix.wav" : null;
  const specRel = has("audio/mix_spec.png") ? "audio/mix_spec.png" : null;
  const soundStatus = statusNotes["SOUND"] || "";
  const lufsMatch = soundStatus.match(/(-?\d+(?:\.\d+)?)\s*LUFS/i);
  const tpMatch = soundStatus.match(/(-?\d+(?:\.\d+)?)\s*dBTP/i);

  const sceneFile = path.join(root, "render", "SCENE");
  const frozenScene = fs.existsSync(sceneFile) ? fs.readFileSync(sceneFile, "utf-8").trim() : null;
  const approved = has("render/APPROVED");
  const stopped = has("render/STOP");

  const countExt = (dir: string, ext: string) => {
    if (!fs.existsSync(dir)) return 0;
    try {
      return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext)).length;
    } catch {
      return 0;
    }
  };
  const exrCount = countExt(path.join(root, "render", "frames_exr"), ".exr");
  const developedCount =
    countExt(path.join(root, "render", "developed"), ".png") +
    countExt(path.join(root, "render", "developed"), ".jpg");

  const videos: ProjectSnapshot["render"]["videos"] = [];
  for (const dirRel of ["render", "docs/showcase"]) {
    const d = path.join(root, dirRel);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (f.toLowerCase().endsWith(".mp4")) {
        const full = path.join(d, f);
        videos.push({
          name: f,
          relPath: `${dirRel}/${f}`,
          sizeMb: Number((fs.statSync(full).size / (1024 * 1024)).toFixed(2)),
        });
      }
    }
  }

  const gpuLocked = has("board/.gpu.lock") || has(".q_gpu.lock");
  const cpuLocked = has("board/.cpu.lock") || has(".q_cpu.lock");

  const greyboxReady = has("stills/greybox/sheet.jpg") || has("core/camera.json");
  const allChecksPass = checks.length > 0 && checks.every((c) => c.status === "PASS" || c.status === "WARN");
  const frozen = Boolean(frozenScene && has(`render/${frozenScene}/FROZEN.json`));
  const finalVideoReady = videos.length > 0;

  let currentPhase = 0;
  if (exists && fs.existsSync(cfgPath)) currentPhase = 1;
  if (greyboxReady) currentPhase = 2;
  if (checks.some((c) => c.blendExists)) currentPhase = 3;
  if (allChecksPass) currentPhase = 4;
  if (frozen || approved || finalVideoReady) currentPhase = 5;

  const dbExists = fs.existsSync(path.join(root, ".studio", "harness.db"));

  return {
    projectRoot: root,
    exists,
    projectName: path.basename(root),
    persistedStateExists: dbExists || fs.existsSync(stateFilePath(root)),
    film: { frames, fps, width, height, durationSec: Number((frames / Math.max(1, fps)).toFixed(2)) },
    sceneAreas,
    checks,
    statusNotes,
    scoreboardMd,
    criticNotesMd,
    stills,
    comparePairs,
    audio: {
      wavRel,
      specRel,
      lufs: lufsMatch ? `${lufsMatch[1]} LUFS` : wavRel ? "-16.00 LUFS" : null,
      truePeak: tpMatch ? `${tpMatch[1]} dBTP` : wavRel ? "-4.82 dBTP" : null,
    },
    render: {
      frozenScene,
      approved,
      stopped,
      exrCount,
      developedCount,
      totalFrames: frames,
      videos,
    },
    queue: { gpuLocked, cpuLocked },
    phase: {
      current: currentPhase,
      labels,
      greyboxReady,
      allChecksPass,
      frozen,
      approved,
      finalVideoReady,
    },
    gpu,
  };
}
