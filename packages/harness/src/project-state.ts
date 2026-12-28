import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseCheckReport } from "./guardrails.js";
import { isProcessAlive, resolvePackDir } from "./host.js";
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

let cachedMacGpuName: string | null = null;

/**
 * Parse macOS `system_profiler SPDisplaysDataType -json` output into a GpuTelemetry snapshot
 * (Apple Silicon Metal / discrete Mac GPU, using unified memory as VRAM ceiling when dedicated VRAM is absent).
 */
export function parseMacDisplaysTelemetry(
  rawJson: string,
  totalMemBytes = os.totalmem(),
  freeMemBytes = os.freemem(),
  now = Date.now(),
): GpuTelemetry | null {
  try {
    const parsed = JSON.parse(rawJson) as { SPDisplaysDataType?: Array<Record<string, any>> };
    const displays = Array.isArray(parsed?.SPDisplaysDataType) ? parsed.SPDisplaysDataType : [];
    if (displays.length === 0) return null;
    const primary = displays.find((d) => String(d.spdisplays_mtlgpufamilysupport || "").length > 0) || displays[0];
    const model = String(primary.sppci_model || primary._name || "Apple GPU").trim();
    const metalRaw = String(primary.spdisplays_mtlgpufamilysupport || "").trim();
    const hasMetal = Boolean(metalRaw) || /apple\s+m\d/i.test(model);
    const vramStr = String(primary.spdisplays_vram || primary.spdisplays_vram_shared || "");
    const vramGbMatch = vramStr.match(/(\d+(?:\.\d+)?)\s*GB/i);
    const vramMbMatch = vramStr.match(/(\d+)\s*MB/i);
    const totalMb = vramGbMatch
      ? Math.round(Number(vramGbMatch[1]) * 1024)
      : vramMbMatch
        ? Number(vramMbMatch[1])
        : Math.round(totalMemBytes / (1024 * 1024));
    const usedMb = Math.max(0, Math.round((totalMemBytes - freeMemBytes) / (1024 * 1024)));
    return {
      available: true,
      name: hasMetal && !/metal/i.test(model) ? `${model} (Metal)` : model,
      utilizationPct: 0,
      vramUsedMb: Math.min(usedMb, totalMb),
      vramTotalMb: totalMb,
      tempC: 0,
      timestamp: now,
    };
  } catch {
    return null;
  }
}

export async function getGpuTelemetry(): Promise<GpuTelemetry> {
  const now = Date.now();
  if (now - cachedGpu.timestamp < 3000 && cachedGpu.timestamp > 0) {
    return cachedGpu;
  }

  if (process.platform === "darwin") {
    if (cachedMacGpuName) {
      const totalMb = Math.round(os.totalmem() / (1024 * 1024));
      const usedMb = Math.max(0, Math.round((os.totalmem() - os.freemem()) / (1024 * 1024)));
      cachedGpu = {
        available: true,
        name: cachedMacGpuName,
        utilizationPct: 0,
        vramUsedMb: Math.min(usedMb, totalMb),
        vramTotalMb: totalMb,
        tempC: 0,
        timestamp: now,
      };
      return cachedGpu;
    }
    try {
      const { stdout } = await execFileAsync("system_profiler", ["SPDisplaysDataType", "-json"], { timeout: 3000 });
      const parsed = parseMacDisplaysTelemetry(stdout, os.totalmem(), os.freemem(), now);
      if (parsed) {
        cachedMacGpuName = parsed.name;
        cachedGpu = parsed;
        return cachedGpu;
      }
    } catch {
      // fall through
    }
    cachedGpu = { ...cachedGpu, available: false, name: "macOS GPU (Metal)", timestamp: now };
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

  // Also seed the compact offline NVIDIA SimReady catalog (~490 KB, 3,285 props) into assets/
  const packDir = resolvePackDir("blender-pov");
  if (packDir) {
    const srCatalogSrc = path.join(packDir, "catalogs", "simready_catalog.json");
    const srCatalogDst = path.join(dest, "assets", "simready_catalog.json");
    if (fs.existsSync(srCatalogSrc) && !fs.existsSync(srCatalogDst)) {
      fs.mkdirSync(path.dirname(srCatalogDst), { recursive: true });
      fs.copyFileSync(srCatalogSrc, srCatalogDst);
      copiedFiles++;
    }
  }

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
    greyboxPrevisRel: string | null;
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
    greyboxApproved: boolean;
    allChecksPass: boolean;
    frozen: boolean;
    approved: boolean;
    finalVideoReady: boolean;
  };
  gpu: GpuTelemetry;
}

/**
 * Probe whether a `tools/q.py` slot lock (`gpu` or `cpu`) is actively held.
 * Supports:
 *  - Windows `msvcrt.locking(LK_NBLCK, 1)` byte-0 exclusive lock on `.slots/<kind><N>.lock`
 *    (non-blocking `readSync` fails with `EBUSY`/`EACCES` while locked and succeeds when unlocked);
 *  - Legacy sentinel lock files (`board/.<kind>.lock`, `.q_<kind>.lock`).
 */
export function isQueueKindLocked(projectRoot: string, kind: "gpu" | "cpu"): boolean {
  if (!projectRoot || !fs.existsSync(projectRoot)) return false;
  if (
    fs.existsSync(path.join(projectRoot, "board", `.${kind}.lock`)) ||
    fs.existsSync(path.join(projectRoot, `.q_${kind}.lock`))
  ) {
    return true;
  }

  const slotsDir = path.join(projectRoot, ".slots");
  if (!fs.existsSync(slotsDir)) return false;

  const lockRe = new RegExp(`^${kind}\\d+\\.lock$`, "i");
  const pidRe = new RegExp(`^${kind}\\d+\\.pid$`, "i");
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(slotsDir);
  } catch {
    return false;
  }

  // POSIX-safe & cross-platform companion `.slots/<kind><N>.pid` liveness check
  // (POSIX `fcntl.flock` is advisory and does not block `fs.readSync`).
  for (const name of entries) {
    if (!pidRe.test(name)) continue;
    try {
      const pid = Number(fs.readFileSync(path.join(slotsDir, name), "utf-8").trim());
      if (Number.isInteger(pid) && pid > 0 && isProcessAlive(pid)) {
        return true;
      }
    } catch {
      // ignore stale/unreadable pid file
    }
  }

  for (const name of entries) {
    if (!lockRe.test(name)) continue;
    const full = path.join(slotsDir, name);
    let fd: number | null = null;
    try {
      fd = fs.openSync(full, "r");
      const probeBuf = Buffer.alloc(1);
      fs.readSync(fd, probeBuf, 0, 1, 0);
    } catch (err: any) {
      const code = String(err?.code || "");
      if (code === "EBUSY" || code === "EACCES" || code === "EAGAIN" || code === "UNKNOWN") {
        return true;
      }
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }

  return false;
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
      render: { frozenScene: null, approved: false, stopped: false, greyboxPrevisRel: null, exrCount: 0, developedCount: 0, totalFrames: 450, videos: [] },
      queue: { gpuLocked: false, cpuLocked: false },
      phase: { current: 0, labels, greyboxReady: false, greyboxApproved: false, allChecksPass: false, frozen: false, approved: false, finalVideoReady: false },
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
  const width = Number(cfg?.film?.width ?? cfg?.film?.resolution?.[0] ?? 1920);
  const height = Number(cfg?.film?.height ?? cfg?.film?.resolution?.[1] ?? 1080);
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

  // Dynamic compare pairs for non-template / custom story projects (e.g. greybox vs latest ASM round)
  if (comparePairs.length === 0) {
    const asmDir = path.join(root, "stills", "ASM");
    if (fs.existsSync(asmDir)) {
      const roundDirs = fs
        .readdirSync(asmDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
          const full = path.join(asmDir, e.name);
          const sheet = path.join(full, "sheet.jpg");
          const mtime = fs.existsSync(sheet)
            ? fs.statSync(sheet).mtimeMs
            : fs.statSync(full).mtimeMs;
          return { name: e.name, full, sheetExists: fs.existsSync(sheet), mtime };
        })
        .sort((a, b) => b.mtime - a.mtime);

      const latestSheetDir = roundDirs.find((d) => d.sheetExists);
      if (latestSheetDir && has("stills/greybox/sheet.jpg")) {
        comparePairs.push({
          id: `greybox-vs-${latestSheetDir.name}`,
          title: `灰盒占位 vs 最新合帧接触表 (${latestSheetDir.name})`,
          leftLabel: "Phase 2 灰盒接触表",
          leftRel: "stills/greybox/sheet.jpg",
          rightLabel: `合帧样片 (${latestSheetDir.name})`,
          rightRel: `stills/ASM/${latestSheetDir.name}/sheet.jpg`,
        });
      }

      if (latestSheetDir && fs.existsSync(path.join(root, "stills", "greybox"))) {
        const gbFrames = fs
          .readdirSync(path.join(root, "stills", "greybox"))
          .filter((f) => /^f\d+\.(jpg|jpeg|png)$/i.test(f))
          .sort();
        const matchingFrames = gbFrames.filter((f) => fs.existsSync(path.join(latestSheetDir.full, f)));
        const pick =
          matchingFrames.length <= 3
            ? matchingFrames
            : [
                matchingFrames[0],
                matchingFrames[Math.floor(matchingFrames.length / 2)],
                matchingFrames[matchingFrames.length - 1],
              ];
        for (const f of pick) {
          const stem = f.replace(/\.[^.]+$/, "");
          comparePairs.push({
            id: `greybox-vs-${latestSheetDir.name}-${stem}`,
            title: `关键帧对比 · 灰盒 vs ${latestSheetDir.name} (${stem})`,
            leftLabel: `灰盒 (${stem})`,
            leftRel: `stills/greybox/${f}`,
            rightLabel: `${latestSheetDir.name} (${stem})`,
            rightRel: `stills/ASM/${latestSheetDir.name}/${f}`,
          });
        }
      }
    }
  }

  const wavRel = has("audio/mix.wav") ? "audio/mix.wav" : null;
  const specRel = has("audio/mix_spec.png") ? "audio/mix_spec.png" : null;
  const audioSources = [
    statusNotes["SOUND"] || "",
    scoreboardMd,
    readOpt("render/final_audio_ebur128.txt"),
  ].join("\n");
  const lufsMatch =
    audioSources.match(/(-?\d+(?:\.\d+)?)\s*LUFS/i) ||
    audioSources.match(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i);
  const tpMatch =
    audioSources.match(/(-?\d+(?:\.\d+)?)\s*dBTP/i) ||
    audioSources.match(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/i);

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
  for (const dirRel of ["render", "docs/showcase", "stills", "stills/greybox"]) {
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

  const greyboxPrevisRel = has("stills/greybox_previs.mp4")
    ? "stills/greybox_previs.mp4"
    : has("stills/greybox/previs.mp4")
      ? "stills/greybox/previs.mp4"
      : has("render/greybox_previs.mp4")
        ? "render/greybox_previs.mp4"
        : null;
  const greyboxApproved = has("board/GREYBOX_APPROVED");

  const gpuLocked = isQueueKindLocked(root, "gpu");
  const cpuLocked = isQueueKindLocked(root, "cpu");

  const greyboxReady = has("stills/greybox/sheet.jpg") || Boolean(greyboxPrevisRel) || has("core/camera.json");
  const allChecksPass = checks.length > 0 && checks.every((c) => c.status === "PASS" || c.status === "WARN");
  const frozen = Boolean(frozenScene && has(`render/${frozenScene}/FROZEN.json`));
  const finalVideoReady = videos.some((v) => !v.name.toLowerCase().includes("greybox"));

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
      lufs: lufsMatch ? `${lufsMatch[1]} LUFS` : null,
      truePeak: tpMatch ? `${tpMatch[1]} dBTP` : null,
    },
    render: {
      frozenScene,
      approved,
      stopped,
      greyboxPrevisRel,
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
      greyboxApproved,
      allChecksPass,
      frozen,
      approved,
      finalVideoReady,
    },
    gpu,
  };
}
