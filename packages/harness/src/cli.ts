#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { startHarnessDaemon } from "./daemon.js";
import {
  detectExistingHost,
  EXIT_CODE_EXISTING_HOST,
  HARNESS_VERSION,
  resolveDefaultProjectRoot,
} from "./host.js";
import { PIPELINE_TASK_CATALOG } from "./pipeline.js";
import { initProjectFromTemplate, inspectProject, setupProjectVenv } from "./project-state.js";
import { CinemaHarnessRuntime } from "./runtime.js";
import { searchSimReadyCatalog } from "./simready-catalog.js";
import type { PipelineTaskId } from "./types.js";
import { runWatchdog } from "./watchdog.js";

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const command = argv[0] || "help";
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === "-h") {
      flags.help = true;
    } else {
      positionals.push(arg);
    }
  }
  return { command, positionals, flags };
}

function flagStr(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function flagNum(flags: Record<string, string | boolean>, key: string): number | undefined {
  const v = flagStr(flags, key);
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function flagBool(flags: Record<string, string | boolean>, key: string): boolean {
  const v = flags[key];
  return v === true || v === "true" || v === "1";
}

function resolveDirArg(flags: Record<string, string | boolean>): string {
  const raw = flagStr(flags, "dir");
  if (raw) return path.resolve(raw);
  return resolveDefaultProjectRoot();
}

function printHelp(): void {
  console.log(`
Headless Cinema CLI (hc v${HARNESS_VERSION})

Usage:
  hc daemon [--port 3777] [--dir <path>] [--web-dir <path>] [--no-auth]
  hc watchdog [--port 3777] [--dir <path>] [--web-dir <path>] [--no-auth]
  hc status [--dir <path>] [--json]
  hc init <targetDir> [--frames 600] [--fps 30] [--areas STAIRWELL,ROOF,SKYLINE] [--venv]
  hc check [AREA] [--dir <path>]
  hc pipeline <taskId> [--dir <path>] [--area X] [--tag v1] [--frames 1,120] [--spp 24] [--scale 50]
  hc bots [--dir <path>] [--json]
  hc bot-add <ID> --name <名称> --areas <A,B> [--budget 0.35] [--dir <path>]
  hc sync-crew [--dir <path>] [--mode compact|per-area] [--areas A,B,C]
  hc approve-greybox [--dir <path>] [--revoke]
  hc simready <query...> [--cat <cat>] [--domain <domain>] [--limit 15] [--dir <path>] [--json]
  hc test-guardrails [--bot BUILDER-A] [--dir <path>]
  hc run "<prompt>" [--bot DIRECTOR] [--dir <path>] [--provider ...] [--model ...] [--base-url ...]

Pipeline tasks: ${PIPELINE_TASK_CATALOG.map((t) => t.id).join(", ")}
`.trim());
}

async function cmdDaemon(flags: Record<string, string | boolean>): Promise<number> {
  const port = flagNum(flags, "port");
  const projectRoot = flagStr(flags, "dir");
  const webDir = flagStr(flags, "web-dir");
  const noAuth = flagBool(flags, "no-auth");

  const started = await startHarnessDaemon({
    port,
    projectRoot,
    webDir,
    auth: !noAuth,
  });

  if (started.status === "existing") {
    console.log(
      `[hc-host] Healthy host v${started.record.version} already running at http://${started.record.host}:${started.record.port} (pid ${started.record.pid}). Exiting with code ${EXIT_CODE_EXISTING_HOST}.`,
    );
    return EXIT_CODE_EXISTING_HOST;
  }

  return await new Promise<number>((resolve) => {
    const shutdown = () => {
      started.close().finally(() => resolve(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function cmdWatchdog(flags: Record<string, string | boolean>): Promise<number> {
  return runWatchdog({
    port: flagNum(flags, "port"),
    projectRoot: flagStr(flags, "dir"),
    webDir: flagStr(flags, "web-dir"),
    noAuth: flagBool(flags, "no-auth"),
  });
}

async function cmdStatus(flags: Record<string, string | boolean>): Promise<number> {
  const dir = resolveDirArg(flags);
  const snapshot = await inspectProject(dir);
  const hostState = await detectExistingHost(HARNESS_VERSION);
  const runtime = new CinemaHarnessRuntime(dir, { persist: false, watchFiles: false });
  const roster = runtime.getRosterSummary();
  runtime.dispose();

  const payload = {
    version: HARNESS_VERSION,
    host:
      hostState.status === "running"
        ? {
            running: true,
            pid: hostState.record.pid,
            url: `http://${hostState.record.host}:${hostState.record.port}`,
            version: hostState.record.version,
          }
        : { running: false },
    project: {
      projectRoot: snapshot.projectRoot,
      exists: snapshot.exists,
      projectName: snapshot.projectName,
      phase: snapshot.phase,
      film: snapshot.film,
      gpu: snapshot.gpu,
      checks: snapshot.checks,
      render: snapshot.render,
      audio: snapshot.audio,
    },
    crew: {
      totalCostUsd: roster.totalCostUsd,
      botCount: roster.bots.length,
    },
  };

  if (flagBool(flags, "json")) {
    console.log(JSON.stringify(payload, null, 2));
    return 0;
  }

  console.log(`\n=== Headless Cinema Status (v${HARNESS_VERSION}) ===`);
  console.log(
    `Host:    ${payload.host.running ? `RUNNING (${payload.host.url}, pid ${payload.host.pid})` : "STOPPED"}`,
  );
  console.log(
    `Project: ${snapshot.projectRoot || "(none)"} ${snapshot.exists ? `[${snapshot.projectName}]` : "[NOT FOUND]"}`,
  );
  if (snapshot.exists) {
    console.log(
      `Phase:   ${snapshot.phase.current}/5 · ${snapshot.phase.labels[snapshot.phase.current] || ""}`,
    );
    console.log(
      `Film:    ${snapshot.film.width}x${snapshot.film.height} @ ${snapshot.film.fps}fps (${snapshot.film.frames} frames, ${snapshot.film.durationSec}s)`,
    );
    console.log(
      `GPU:     ${snapshot.gpu.available ? `${snapshot.gpu.name} (${snapshot.gpu.utilizationPct}%, ${snapshot.gpu.vramUsedMb}/${snapshot.gpu.vramTotalMb} MB, ${snapshot.gpu.tempC}C)` : snapshot.gpu.name}`,
    );
    console.log(`Render:  frozen=${snapshot.render.frozenScene || "none"} approved=${snapshot.render.approved} exr=${snapshot.render.exrCount}/${snapshot.render.totalFrames} dev=${snapshot.render.developedCount} mp4=${snapshot.render.videos.length}`);
    console.log(`Crew:    ${roster.bots.length} bots · cumulative spend $${roster.totalCostUsd.toFixed(4)}`);
    console.log("Checks:");
    for (const c of snapshot.checks) {
      console.log(
        `  - ${c.area.padEnd(12)} ${c.status.padEnd(8)} (${c.failCount} FAIL, ${c.warnCount} WARN, ${c.blendSizeMb} MB)`,
      );
    }
  }
  console.log("");
  return 0;
}

async function cmdInit(positionals: string[], flags: Record<string, string | boolean>): Promise<number> {
  const targetDir = positionals[0];
  if (!targetDir) {
    console.error("Error: missing <targetDir>. Usage: hc init <targetDir> [--frames 600] [--fps 30] [--areas A,B]");
    return 1;
  }
  const frames = flagNum(flags, "frames");
  const fps = flagNum(flags, "fps");
  const areasRaw = flagStr(flags, "areas");
  const sceneAreas = areasRaw
    ? areasRaw
        .split(/[,，\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    : undefined;

  const res = initProjectFromTemplate(targetDir, { frames, fps, sceneAreas });
  if (!res.ok) {
    console.error(`Init failed: ${res.error}`);
    return 1;
  }
  console.log(`Initialized Headless Cinema project at: ${res.projectRoot}`);
  console.log(`Copied ${res.copiedFiles} template files.`);
  if (sceneAreas) console.log(`Configured areas: ${sceneAreas.join(", ")}`);

  if (flagBool(flags, "venv")) {
    console.log("Setting up Python virtual environment (uv preferred)...");
    const venv = await setupProjectVenv(res.projectRoot);
    console.log(`Venv setup (${venv.method}): ${venv.ok ? "OK" : "FAILED"}`);
    if (venv.output) console.log(venv.output);
    if (!venv.ok) return 1;
  }
  return 0;
}

async function cmdCheck(positionals: string[], flags: Record<string, string | boolean>): Promise<number> {
  const dir = resolveDirArg(flags);
  if (!dir || !fs.existsSync(dir)) {
    console.error(`Project directory does not exist: ${dir}`);
    return 1;
  }
  const area = positionals[0]?.trim().toUpperCase();
  if (!area) {
    const snap = await inspectProject(dir);
    for (const c of snap.checks) {
      console.log(
        `${c.area.padEnd(12)} ${c.status.padEnd(8)} FAIL=${c.failCount} WARN=${c.warnCount} blend=${c.blendExists ? `${c.blendSizeMb}MB` : "missing"}`,
      );
    }
    return snap.checks.some((c) => c.status === "FAIL") ? 1 : 0;
  }

  const runtime = new CinemaHarnessRuntime(dir, { persist: false, watchFiles: false });
  try {
    const started = runtime.pipeline.startJob({ taskId: "check_area", area }, (line) => console.log(line));
    if (!started.ok) {
      console.error(started.error);
      return 1;
    }
    const done = await started.wait;
    return done.exitCode ?? (done.status === "done" ? 0 : 1);
  } finally {
    runtime.dispose();
  }
}

async function cmdPipeline(positionals: string[], flags: Record<string, string | boolean>): Promise<number> {
  const taskId = positionals[0] as PipelineTaskId | undefined;
  const valid = new Set(PIPELINE_TASK_CATALOG.map((t) => t.id));
  valid.add("check_area");
  if (!taskId || !valid.has(taskId)) {
    console.error(
      `Invalid or missing pipeline taskId. Valid tasks: ${Array.from(valid).join(", ")}`,
    );
    return 1;
  }
  const dir = resolveDirArg(flags);
  if (!dir || !fs.existsSync(dir)) {
    console.error(`Project directory does not exist: ${dir}`);
    return 1;
  }

  const runtime = new CinemaHarnessRuntime(dir, { persist: false, watchFiles: false });
  try {
    const started = runtime.pipeline.startJob(
      {
        taskId,
        area: flagStr(flags, "area"),
        frames: flagStr(flags, "frames"),
        spp: flagNum(flags, "spp"),
        scale: flagNum(flags, "scale"),
        tag: flagStr(flags, "tag"),
        allowGrey: flagBool(flags, "allow-grey"),
        preview: flagBool(flags, "preview"),
        outName: flagStr(flags, "out"),
      },
      (line) => console.log(line),
    );
    if (!started.ok) {
      console.error(`Pipeline error: ${started.error}`);
      return 1;
    }
    const done = await started.wait;
    console.log(`\n[pipeline] ${done.label} finished with status=${done.status} exitCode=${done.exitCode}`);
    return done.exitCode ?? (done.status === "done" ? 0 : 1);
  } finally {
    runtime.dispose();
  }
}

async function cmdBots(flags: Record<string, string | boolean>): Promise<number> {
  const dir = resolveDirArg(flags);
  const runtime = new CinemaHarnessRuntime(dir, { persist: false, watchFiles: false });
  const summary = runtime.getRosterSummary();
  runtime.dispose();

  if (flagBool(flags, "json")) {
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  }

  console.log(`\n=== Crew Roster (${summary.bots.length} bots · total $${summary.totalCostUsd.toFixed(4)}) ===`);
  for (const b of summary.bots) {
    const tag = b.role.isPrimary ? "PRIMARY" : b.role.isCustom ? "CUSTOM" : b.role.modelTier.toUpperCase();
    console.log(
      `  ${b.role.id.padEnd(12)} [${tag.padEnd(7)}] ${b.role.name.padEnd(8)} | gate=${b.role.requiredGate.padEnd(14)} | budget=$${b.role.budgetUsd.toFixed(2)} | areas=${b.role.areas.join(",") || "-"}`,
    );
  }
  console.log("");
  return 0;
}

async function cmdBotAdd(positionals: string[], flags: Record<string, string | boolean>): Promise<number> {
  const id = positionals[0];
  const name = flagStr(flags, "name") || id;
  const areasRaw = flagStr(flags, "areas") || "";
  const areas = areasRaw
    .split(/[,，\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const budgetUsd = flagNum(flags, "budget");
  const dir = resolveDirArg(flags);

  if (!id || areas.length === 0) {
    console.error("Usage: hc bot-add <ID> --name <名称> --areas <A,B> [--budget 0.35] [--dir <path>]");
    return 1;
  }
  if (!dir || !fs.existsSync(dir)) {
    console.error(`Project directory does not exist: ${dir}`);
    return 1;
  }

  const runtime = new CinemaHarnessRuntime(dir, { persist: true, watchFiles: false });
  try {
    const res = runtime.addBuilderBot({ id, name, areas, budgetUsd });
    if (!res.ok) {
      console.error(`Error: ${res.error}`);
      return 1;
    }
    console.log(`Added custom builder bot ${res.role!.id} (${res.role!.name}) for areas: ${res.role!.areas.join(", ")}`);
    console.log(`Allowed write prefixes: ${res.role!.allowedWritePrefixes.join(", ")}`);
    return 0;
  } finally {
    runtime.dispose();
  }
}

async function cmdTestGuardrails(flags: Record<string, string | boolean>): Promise<number> {
  const botId = (flagStr(flags, "bot") || "BUILDER-A").toUpperCase();
  const dir = resolveDirArg(flags);
  const runtime = new CinemaHarnessRuntime(dir, { persist: false, watchFiles: false });
  try {
    if (!runtime.bots.has(botId)) {
      console.error(`Unknown bot: ${botId}`);
      return 1;
    }
    const rPath = runtime.testGuardrail(botId, "path_violation");
    const rCmd = runtime.testGuardrail(botId, "bare_blender");
    const rGate = runtime.testGuardrail(botId, "completion_gate");

    console.log(`\n=== Guardrail Self-Test (${botId} @ ${dir || "(no project)"}) ===`);
    console.log(`[1] Path Fence:      ${!rPath.ok ? "BLOCKED (expected)" : "UNEXPECTED ALLOW"} -> ${rPath.code}`);
    console.log(`    ${rPath.reason}`);
    console.log(`[2] Command Fence:   ${!rCmd.ok ? "BLOCKED (expected)" : "UNEXPECTED ALLOW"} -> ${rCmd.code}`);
    console.log(`    ${rCmd.reason}`);
    console.log(`[3] Completion Gate: ${rGate.ok ? "PASSED" : "PENDING/REJECTED"} -> ${rGate.code}`);
    console.log(`    ${rGate.reason}\n`);

    const fencesWorking = !rPath.ok && !rCmd.ok;
    return fencesWorking ? 0 : 1;
  } finally {
    runtime.dispose();
  }
}

async function cmdRun(positionals: string[], flags: Record<string, string | boolean>): Promise<number> {
  const prompt = positionals.join(" ").trim();
  if (!prompt) {
    console.error('Usage: hc run "<prompt>" [--bot DIRECTOR] [--dir <path>] [--provider ...] [--model ...]');
    return 1;
  }
  const botId = (flagStr(flags, "bot") || "DIRECTOR").toUpperCase();
  const dir = resolveDirArg(flags);
  const runtime = new CinemaHarnessRuntime(dir, { persist: Boolean(dir && fs.existsSync(dir)), watchFiles: false });

  try {
    const provider = flagStr(flags, "provider");
    const modelId = flagStr(flags, "model");
    const baseUrl = flagStr(flags, "base-url");
    const apiKey = flagStr(flags, "api-key");
    if (provider || modelId || baseUrl || apiKey) {
      runtime.updateBotConfig(botId, {
        hasCustomModel: true,
        ...(provider ? { provider } : {}),
        ...(modelId ? { modelId } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
      });
    }

    console.log(`[hc run] bot=${botId} project=${dir || "(none)"}\n`);
    const result = await runtime.runPromptAndWait(botId, prompt, (ev) => {
      if (ev.kind === "user") return;
      const prefix = `[${ev.botId} · ${ev.kind.toUpperCase()}]`;
      console.log(`${prefix} ${ev.title}`);
      if (ev.body) {
        const indented = ev.body
          .split("\n")
          .map((l) => `  ${l}`)
          .join("\n");
        console.log(indented);
      }
      console.log("");
    });

    console.log(
      `--- Done: ok=${result.ok} status=${result.status} gate=${result.gate.code} cost=$${result.costUsd.toFixed(4)} blocks=${result.guardrailBlocks} ---`,
    );
    if (result.error) console.error(`Error: ${result.error}`);
    return result.ok ? 0 : 1;
  } finally {
    runtime.dispose();
  }
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseArgv(process.argv.slice(2));
  if (flags.help || command === "help" || command === "--help" || command === "-h") {
    printHelp();
    process.exit(0);
  }

  let code = 0;
  switch (command) {
    case "daemon":
      code = await cmdDaemon(flags);
      break;
    case "watchdog":
      code = await cmdWatchdog(flags);
      break;
    case "status":
      code = await cmdStatus(flags);
      break;
    case "init":
      code = await cmdInit(positionals, flags);
      break;
    case "check":
      code = await cmdCheck(positionals, flags);
      break;
    case "pipeline":
      code = await cmdPipeline(positionals, flags);
      break;
    case "bots":
      code = await cmdBots(flags);
      break;
    case "bot-add":
      code = await cmdBotAdd(positionals, flags);
      break;
    case "sync-crew": {
      const dir = resolveDirArg(flags);
      const modeRaw = flagStr(flags, "mode");
      const mode = modeRaw === "compact" || modeRaw === "per-area" ? modeRaw : undefined;
      const areasRaw = flagStr(flags, "areas");
      const areas = areasRaw ? areasRaw.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
      const runtime = new CinemaHarnessRuntime(dir, { persist: true, watchFiles: false });
      try {
        const res = runtime.syncRosterToProjectAreas({ areas, mode });
        console.log(JSON.stringify(res, null, 2));
        code = res.ok ? 0 : 1;
      } finally {
        runtime.dispose();
      }
      break;
    }
    case "approve-greybox": {
      const dir = resolveDirArg(flags);
      if (!dir || !fs.existsSync(dir)) {
        console.error(`Project directory not found: ${dir}`);
        code = 1;
        break;
      }
      const boardDir = path.join(dir, "board");
      fs.mkdirSync(boardDir, { recursive: true });
      const marker = path.join(boardDir, "GREYBOX_APPROVED");
      if (flagBool(flags, "revoke")) {
        if (fs.existsSync(marker)) fs.unlinkSync(marker);
        console.log(`Removed ${marker}`);
      } else {
        fs.writeFileSync(marker, `Greybox approved via hc CLI at ${new Date().toISOString()}\n`, "utf-8");
        console.log(`Approved Phase 2 greybox: ${marker}`);
      }
      code = 0;
      break;
    }
    case "simready": {
      const dir = resolveDirArg(flags);
      const res = searchSimReadyCatalog({
        query: positionals.join(" "),
        category: flagStr(flags, "cat"),
        domain: flagStr(flags, "domain"),
        limit: flagNum(flags, "limit") ?? 15,
        projectRoot: dir || undefined,
      });
      if (!res.ok) {
        console.error(res.error || "SimReady catalog unavailable");
        code = 1;
        break;
      }
      if (flagBool(flags, "json")) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`NVIDIA SimReady Catalog (${res.totalAssets} props, CC-BY-4.0) -> ${res.matches.length} matches:`);
        for (const m of res.matches) {
          const state = m.materializedInProject ? "project-ready" : m.cachedInGlobalCache ? "cached-offline" : "on-demand";
          console.log(`  ${m.id} | ${m.name} | cat=${m.cat} | domain=${m.domain} | ${state}`);
        }
      }
      code = 0;
      break;
    }
    case "test-guardrails":
      code = await cmdTestGuardrails(flags);
      break;
    case "run":
      code = await cmdRun(positionals, flags);
      break;
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      code = 1;
      break;
  }

  process.exit(code);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
