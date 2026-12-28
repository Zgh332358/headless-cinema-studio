import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  ACTIVE_TURN_MAX_LIVE_IMAGES,
  auditCriticApprovalIntegrity,
  buildStructuredBlenderInvocation,
  checkCommandFence,
  checkCompletionGate,
  checkGreyboxApprovalGate,
  checkPathFence,
  CinemaHarnessRuntime,
  compactMessagesForLlm,
  createRetryingStream,
  DEFAULT_ROSTER,
  DISPATCH_SUMMARY_MAX_CHARS,
  evaluateTurnLoopGuard,
  EXIT_CODE_EXISTING_HOST,
  getHostFilePath,
  getLastRunLogPath,
  grepProjectFiles,
  handleBoardMail,
  initProjectFromTemplate,
  inspectPiTurnOutcome,
  inspectProject,
  isContentFilterError,
  isQueueKindLocked,
  isTransientRetryableError,
  listProjectDir,
  loadPackRoster,
  MAX_DISPATCHES_PER_REQUEST,
  parseRetryAfterMs,
  readProjectFilePaged,
  runWatchdog,
  savePersistedState,
  sqliteDbPath,
  startHarnessDaemon,
} from "../dist/index.js";
import { createAssistantMessageEventStream } from "@mariozechner/pi-ai";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore Windows transient handle
  }
}

test("1. Three hard guardrail hooks (Path Fence, Command Fence, Completion Gate)", () => {
  const tmpProject = makeTempDir("hc-guard-");
  try {
    const compactRoster = loadPackRoster("blender-pov", "compact-7");
    const builderA = compactRoster.find((r) => r.id === "BUILDER-A");
    const critic = DEFAULT_ROSTER.find((r) => r.id === "CRITIC");
    const sound = DEFAULT_ROSTER.find((r) => r.id === "SOUND");
    assert.ok(builderA && critic && sound);

    // Path Fence
    assert.equal(checkPathFence(tmpProject, builderA, "../escape.txt").code, "PATH_FENCE_OUTSIDE_ROOT");
    assert.equal(checkPathFence(tmpProject, builderA, "core/layout.py").code, "PATH_FENCE_VIOLATION");
    assert.equal(checkPathFence(tmpProject, builderA, "render/APPROVED").code, "PATH_FENCE_APPROVAL_LOCK");
    assert.equal(checkPathFence(tmpProject, builderA, "work/SHELL/build.py").ok, true);

    // Command Fence
    assert.equal(checkCommandFence(builderA, "blender --python work/SHELL/build.py").code, "COMMAND_FENCE_BYPASS_QUEUE");
    assert.equal(checkCommandFence(builderA, "python tools/q.py cpu -- blender -Y --python work/SHELL/build.py").code, "COMMAND_FENCE_GUI_BLENDER");
    assert.equal(checkCommandFence(builderA, "python tools/q.py cpu -- blender -b --python work/SHELL/build.py").code, "COMMAND_FENCE_MISSING_SAFE_Y");
    assert.equal(checkCommandFence(builderA, "taskkill /F /IM blender.exe").code, "COMMAND_FENCE_PROCESS_KILL");
    assert.equal(checkCommandFence(builderA, "python render/freeze.py v1").code, "COMMAND_FENCE_DIRECTOR_ONLY");
    assert.equal(checkCommandFence(critic, "python work/LIVING/build.py").code, "COMMAND_FENCE_CRITIC_READONLY");
    assert.equal(checkCommandFence(sound, "python -c \"import numpy as np; np.sin(440)\"").code, "COMMAND_FENCE_NO_SYNTH_AUDIO");
    assert.equal(
      checkCommandFence(builderA, "python tools/q.py cpu -- blender -b -Y --factory-startup --python core/check.py -- SHELL").ok,
      true,
    );

    // Completion Gate (fail -> pass)
    const gateBefore = checkCompletionGate(tmpProject, builderA);
    assert.equal(gateBefore.ok, false);
    assert.equal(gateBefore.code, "COMPLETION_GATE_FAILED");

    fs.mkdirSync(path.join(tmpProject, "publish"), { recursive: true });
    fs.mkdirSync(path.join(tmpProject, "board", "check"), { recursive: true });
    for (const area of builderA.areas) {
      fs.writeFileSync(path.join(tmpProject, "publish", `${area}.blend`), "BLENDER_FAKE", "utf-8");
      fs.writeFileSync(path.join(tmpProject, "board", "check", `${area}.txt`), "SUMMARY: 0 FAIL, 0 WARN\n", "utf-8");
    }
    const gateAfter = checkCompletionGate(tmpProject, builderA);
    assert.equal(gateAfter.ok, true);
    assert.equal(gateAfter.code, "COMPLETION_GATE_PASSED");
  } finally {
    rmDirSafe(tmpProject);
  }
});

test("2. Single-instance host.json lock, Bearer Token 401 guard, and strict CORS", async () => {
  const tmpHome = makeTempDir("hc-home-");
  const tmpProj = makeTempDir("hc-proj-");
  const prevHome = process.env.HC_HOME_DIR;
  process.env.HC_HOME_DIR = tmpHome;

  let d1 = null;
  try {
    d1 = await startHarnessDaemon({
      port: 0,
      projectRoot: tmpProj,
      auth: true,
      singleInstance: true,
      writeHostLock: true,
      persist: false,
      watchFiles: false,
      quiet: true,
    });
    assert.equal(d1.status, "started");

    // Verify host.json created
    const hostFile = getHostFilePath();
    assert.equal(fs.existsSync(hostFile), true);
    const rec = JSON.parse(fs.readFileSync(hostFile, "utf-8"));
    assert.equal(rec.pid, process.pid);
    assert.equal(rec.port, d1.port);
    assert.equal(rec.token, d1.token);
    assert.equal(rec.token.length, 64);

    // /api/health works without token
    const healthRes = await fetch(`${d1.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    // /api/state without token -> 401
    const unauthRes = await fetch(`${d1.baseUrl}/api/state`);
    assert.equal(unauthRes.status, 401);

    // /api/state with wrong token -> 401
    const badTokenRes = await fetch(`${d1.baseUrl}/api/state`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    assert.equal(badTokenRes.status, 401);

    // /api/state with valid Bearer token -> 200
    const okRes = await fetch(`${d1.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${d1.token}` },
    });
    assert.equal(okRes.status, 200);
    const stateJson = await okRes.json();
    assert.equal(stateJson.project.projectRoot, path.resolve(tmpProj));

    // Tauri v2 desktop origins (Windows http://tauri.localhost, https://tauri.localhost, macOS/Linux tauri://localhost) -> 200
    for (const origin of ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"]) {
      const tauriRes = await fetch(`${d1.baseUrl}/api/state`, {
        headers: {
          Authorization: `Bearer ${d1.token}`,
          Origin: origin,
        },
      });
      assert.equal(tauriRes.status, 200, `Origin ${origin} should be allowed`);
    }

    // Disallowed external Origin -> 403
    const badOriginRes = await fetch(`${d1.baseUrl}/api/state`, {
      headers: {
        Authorization: `Bearer ${d1.token}`,
        Origin: "https://evil.example.com",
      },
    });
    assert.equal(badOriginRes.status, 403);

    // Second daemon detects healthy existing host and returns exitCode 3
    const d2 = await startHarnessDaemon({
      port: 0,
      projectRoot: tmpProj,
      singleInstance: true,
      quiet: true,
    });
    assert.equal(d2.status, "existing");
    assert.equal(d2.exitCode, EXIT_CODE_EXISTING_HOST);
    assert.equal(d2.record.port, d1.port);

    await d1.close();
    d1 = null;
    assert.equal(fs.existsSync(hostFile), false);
  } finally {
    if (d1 && d1.status === "started") await d1.close();
    if (prevHome === undefined) delete process.env.HC_HOME_DIR;
    else process.env.HC_HOME_DIR = prevHome;
    rmDirSafe(tmpHome);
    rmDirSafe(tmpProj);
  }
});

test("3. SQLite persistence excludes apiKey, strips image base64, and migrates legacy JSON", () => {
  const tmpProj = makeTempDir("hc-sqlite-");
  const SECRET_KEY = "sk-SUPER-SECRET-KEY-NEVER-PERSIST-999";
  const IMAGE_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

  try {
    // 3a. Direct SQLite persistence check
    const rt = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false });
    rt.updateModelConfig("high", { provider: "stepfun", modelId: "step-5", apiKey: SECRET_KEY });
    rt.updateBotConfig("LIGHT", { hasCustomModel: true, provider: "openai", modelId: "gpt-4.1", apiKey: SECRET_KEY });
    const added = rt.addBuilderBot({ id: "BUILDER-D", name: "建景 D 组", areas: ["ROOF", "SKYLINE"], budgetUsd: 0.45 });
    assert.equal(added.ok, true);

    // Inject a message containing an inline base64 image payload
    const lightBot = rt.bots.get("LIGHT");
    const mainBr = lightBot.branches.get("main");
    mainBr.messages.push({
      role: "toolResult",
      toolCallId: "tc_1",
      toolName: "read",
      content: [
        { type: "text", text: "Loaded image stills/LIGHT/f0001.png" },
        { type: "image", data: IMAGE_B64, mimeType: "image/png" },
      ],
      details: { path: "stills/LIGHT/f0001.png" },
      isError: false,
      timestamp: Date.now(),
    });
    rt.persistNow();
    rt.dispose();

    const dbPath = sqliteDbPath(tmpProj);
    assert.equal(fs.existsSync(dbPath), true);

    // Inspect SQLite tables & raw file content directly
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const metaRows = db.prepare("SELECT * FROM meta").all();
    const botRows = db.prepare("SELECT * FROM bots").all();
    const brRows = db.prepare("SELECT * FROM branches WHERE bot_id = 'LIGHT'").all();
    db.close();

    const dump = JSON.stringify({ metaRows, botRows, brRows });
    assert.equal(dump.includes(SECRET_KEY), false, "API key must NEVER exist in SQLite");
    assert.equal(dump.includes(IMAGE_B64), false, "Base64 image payload must NEVER exist in SQLite");
    assert.equal(dump.includes("stills/LIGHT/f0001.png"), true, "Image path placeholder should remain");
    assert.equal(botRows.some((r) => r.id === "BUILDER-D"), true, "Custom builder bot must persist");

    // Re-hydrate in a fresh runtime instance
    const rt2 = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false });
    assert.equal(rt2.bots.has("BUILDER-D"), true);
    assert.equal(rt2.bots.get("LIGHT").providerConfig.apiKey, undefined);
    rt2.dispose();

    // 3b. Legacy .studio/harness-state.json one-time migration
    const tmpLegacy = makeTempDir("hc-legacy-");
    try {
      const legacyState = rt2.buildPersistedState();
      savePersistedState(tmpLegacy, legacyState);
      const rtMig = new CinemaHarnessRuntime(tmpLegacy, { persist: true, watchFiles: false });
      assert.equal(rtMig.bots.has("BUILDER-D"), true);
      assert.equal(fs.existsSync(sqliteDbPath(tmpLegacy)), true, "Legacy JSON should migrate to harness.db");
      rtMig.dispose();
    } finally {
      rmDirSafe(tmpLegacy);
    }
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("4. Hive dispatch_bot: truncation + read_dispatch_output, auto-rework loop, async wait, and 20-call hard cap", async () => {
  const tmpProj = makeTempDir("hc-dispatch-");
  try {
    let builderAttempts = 0;

    const rt = new CinemaHarnessRuntime(tmpProj, {
      persist: true,
      watchFiles: false,
      preset: "compact-7",
      subBotExecutor: async (botId, prompt) => {
        if (botId === "CRITIC") {
          // Make critic gate pass so we test pure truncation + read_dispatch_output
          fs.mkdirSync(path.join(tmpProj, "review"), { recursive: true });
          fs.writeFileSync(path.join(tmpProj, "review", "NOTES.md"), "# Notes\n", "utf-8");
          fs.writeFileSync(path.join(tmpProj, "review", "SCOREBOARD.md"), "# Scoreboard\n", "utf-8");
          return {
            ok: true,
            output: "结论：首轮审片评分 8.5/10，门框接触阴影达标。\n" + "细节日志行_".repeat(900),
          };
        }
        if (botId === "BUILDER-A") {
          builderAttempts += 1;
          if (builderAttempts === 1) {
            return { ok: true, output: "首次建模完成，但尚未运行体检脚本。" };
          }
          if (builderAttempts === 2) {
            // Second attempt (auto-rework!) writes required artifacts so Completion Gate passes
            assert.equal(prompt.includes("自动打回返工"), true);
            fs.mkdirSync(path.join(tmpProj, "publish"), { recursive: true });
            fs.mkdirSync(path.join(tmpProj, "board", "check"), { recursive: true });
            for (const area of ["SHELL", "DOOR"]) {
              fs.writeFileSync(path.join(tmpProj, "publish", `${area}.blend`), "BLENDER", "utf-8");
              fs.writeFileSync(path.join(tmpProj, "board", "check", `${area}.txt`), "0 FAIL, 0 WARN\n", "utf-8");
            }
            return { ok: true, output: "返工完成：SHELL 与 DOOR 均已通过 0 FAIL 体检。" };
          }
          return { ok: true, output: "并行任务完成：SHELL 与 DOOR 已验证。" };
        }
        return { ok: true, output: `OK from ${botId}` };
      },
    });

    // 4a. First-line conclusion + 4000-char truncation + read_dispatch_output
    const rCritic = await rt.dispatchBot({ botId: "CRITIC", task: "审片打分" });
    assert.equal(rCritic.ok, true);
    assert.equal(rCritic.async, false);
    assert.equal(rCritic.result.firstLine, "结论：首轮审片评分 8.5/10，门框接触阴影达标。");
    assert.equal(rCritic.result.truncated, true);
    assert.ok(rCritic.result.totalChars > DISPATCH_SUMMARY_MAX_CHARS);
    assert.equal(rCritic.result.summary.includes("read_dispatch_output"), true);

    const tail = rt.readDispatchOutput(rCritic.result.dispatchId, DISPATCH_SUMMARY_MAX_CHARS, 4000);
    assert.equal(tail.ok, true);
    assert.ok(tail.chunk.length > 0);

    // 4b. Auto-rework loop on Completion Gate failure
    const rBuilder = await rt.dispatchBot({
      botId: "BUILDER-A",
      task: "构建 SHELL 与 DOOR",
      autoRework: true,
      maxReworkRounds: 2,
    });
    assert.equal(rBuilder.ok, true);
    assert.equal(rBuilder.async, false);
    assert.equal(rBuilder.result.attempts, 2);
    assert.equal(rBuilder.result.gateOk, true);
    assert.equal(rBuilder.result.ok, true);

    // 4c. Async parallel dispatch + waitBots
    const a1 = await rt.dispatchBot({ botId: "CRITIC", task: "并行任务 1", async: true });
    const a2 = await rt.dispatchBot({ botId: "BUILDER-A", task: "并行任务 2", async: true });
    assert.equal(a1.ok && a1.async, true);
    assert.equal(a2.ok && a2.async, true);
    const waited = await rt.waitBots([a1.dispatchId, a2.dispatchId]);
    assert.equal(waited.length, 2);
    assert.equal(waited.every((w) => w.ok), true);

    // 4d. Hard 20-dispatch cap per Director request
    rt.resetDirectorDispatchCounter();
    for (let i = 0; i < MAX_DISPATCHES_PER_REQUEST; i++) {
      const r = await rt.dispatchBot({ botId: "CRITIC", task: `batch #${i + 1}`, autoRework: false });
      assert.equal(r.ok, true, `Dispatch #${i + 1} should succeed`);
    }
    const blocked = await rt.dispatchBot({ botId: "CRITIC", task: "overflow #21", autoRework: false });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "DISPATCH_LIMIT_EXCEEDED");

    rt.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("5. Watchdog exit code handling & self-contained hc init template check", async () => {
  const tmpHome = makeTempDir("hc-wd-home-");
  const prevHome = process.env.HC_HOME_DIR;
  process.env.HC_HOME_DIR = tmpHome;

  try {
    // Watchdog exits cleanly on code 3 (existing host)
    const codeExisting = await runWatchdog({
      spawnTarget: { exe: process.execPath, args: ["-e", `process.exit(${EXIT_CODE_EXISTING_HOST})`] },
      backoffMs: [10, 10, 10],
    });
    assert.equal(codeExisting, EXIT_CODE_EXISTING_HOST);

    // Watchdog stops after 3 cold-start crashes and writes last-run.log
    const codeCrash = await runWatchdog({
      spawnTarget: { exe: process.execPath, args: ["-e", "console.error('boom'); process.exit(1)"] },
      backoffMs: [15, 15, 15],
      coldStartWindowMs: 5000,
    });
    assert.equal(codeCrash, 1);
    const logPath = getLastRunLogPath();
    assert.equal(fs.existsSync(logPath), true);
    const logTxt = fs.readFileSync(logPath, "utf-8");
    assert.equal(logTxt.includes("boom"), true);
    assert.equal(logTxt.includes("3 consecutive cold-start failures"), true);

    // Self-contained initProjectFromTemplate works with zero personal hardcoded paths
    const initTarget = path.join(makeTempDir("hc-init-parent-"), "my-film");
    try {
      const initRes = initProjectFromTemplate(initTarget, {
        frames: 600,
        fps: 30,
        sceneAreas: ["STAIRWELL", "ROOF", "SKYLINE"],
      });
      assert.equal(initRes.ok, true);
      assert.ok(initRes.copiedFiles > 20);
      const cfg = JSON.parse(fs.readFileSync(path.join(initTarget, "config.json"), "utf-8"));
      assert.equal(cfg.film.frames, 600);
      assert.equal(cfg.film.fps, 30);
      assert.deepEqual(cfg.scene_areas, ["STAIRWELL", "ROOF", "SKYLINE"]);
    } finally {
      rmDirSafe(path.dirname(initTarget));
    }
  } finally {
    if (prevHome === undefined) delete process.env.HC_HOME_DIR;
    else process.env.HC_HOME_DIR = prevHome;
    rmDirSafe(tmpHome);
  }
});

test("6. Per-Subagent independent endpoints, shared provider key pool, and zero plaintext key persistence", () => {
  const tmpProj = makeTempDir("hc-subagent-models-");
  const STEP_KEY = "sk-stepfun-shared-secret-test";
  const RELAY_KEY = "sk-custom-relay-dedicated-test";

  try {
    const rt = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false, preset: "compact-7" });

    // 1. DIRECTOR already has an independent custom config on stepfun without a dedicated key
    rt.updateBotConfig("DIRECTOR", {
      hasCustomModel: true,
      mode: "builtin",
      provider: "stepfun",
      modelId: "step-5",
      baseUrl: "https://api.stepfun.com/v1",
    });
    rt.bots.get("DIRECTOR").status = "needs_input";

    // 2. Saving the stepfun key at provider level MUST immediately unlock DIRECTOR (even with hasCustomModel=true)
    const provRes = rt.upsertProviderProfile({
      id: "stepfun",
      mode: "builtin",
      baseUrl: "https://api.stepfun.com/v1",
      models: ["step-5", "step-2-mini"],
      apiKey: STEP_KEY,
    });
    assert.equal(provRes.ok, true);

    const summary1 = rt.getRosterSummary();
    const director1 = summary1.bots.find((b) => b.role.id === "DIRECTOR");
    assert.equal(director1.botConfig.hasKey, true, "DIRECTOR must inherit provider pool key");
    assert.equal(director1.botConfig.keySource, "provider_pool");
    assert.equal(director1.status, "idle", "DIRECTOR must recover from needs_input when key is configured");

    // 3. BUILDER-A configures a completely independent custom API endpoint with dedicated key
    const builderRes = rt.updateBotConfig("BUILDER-A", {
      hasCustomModel: true,
      mode: "custom",
      api: "openai-completions",
      provider: "my-relay",
      modelId: "deepseek-r1-custom",
      baseUrl: "https://relay.example.com/v1",
      apiKey: RELAY_KEY,
      syncProviderKey: false,
    });
    assert.equal(builderRes.ok, true);

    // 4. Updating initial global defaults must NOT silently overwrite DIRECTOR or BUILDER-A
    rt.updateModelConfig("fast", {
      provider: "deepseek",
      modelId: "deepseek-chat",
      baseUrl: "https://api.deepseek.com/v1",
    });
    const summary2 = rt.getRosterSummary();
    const builderA2 = summary2.bots.find((b) => b.role.id === "BUILDER-A");
    assert.equal(builderA2.botConfig.provider, "my-relay");
    assert.equal(builderA2.botConfig.modelId, "deepseek-r1-custom");
    assert.equal(builderA2.botConfig.mode, "custom");
    assert.equal(builderA2.botConfig.keySource, "bot_dedicated");

    rt.persistNow();
    rt.dispose();

    // 5. Verify SQLite keeps all non-secret endpoints & profiles, with ZERO plaintext API keys
    const dbFile = sqliteDbPath(tmpProj);
    const rawBytes = fs.readFileSync(dbFile).toString("utf-8");
    assert.equal(rawBytes.includes(STEP_KEY), false, "Provider key must NEVER touch SQLite");
    assert.equal(rawBytes.includes(RELAY_KEY), false, "Dedicated bot key must NEVER touch SQLite");

    // 6. Fresh runtime reloads saved endpoints and hydrates memory keys via Keychain bridge payload
    const rt2 = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false });
    const reloadedBuilder = rt2.getRosterSummary().bots.find((b) => b.role.id === "BUILDER-A");
    assert.equal(reloadedBuilder.botConfig.provider, "my-relay");
    assert.equal(reloadedBuilder.botConfig.baseUrl, "https://relay.example.com/v1");
    assert.equal(reloadedBuilder.botConfig.modelId, "deepseek-r1-custom");
    assert.equal(reloadedBuilder.botConfig.hasKey, false);

    const hyd = rt2.hydrateMemoryKeys({
      providers: { stepfun: STEP_KEY },
      bots: { "BUILDER-A": RELAY_KEY },
    });
    assert.equal(hyd.hydratedProviders, 1);
    assert.equal(hyd.hydratedBots, 1);

    const summaryAfterHydrate = rt2.getRosterSummary();
    assert.equal(summaryAfterHydrate.bots.find((b) => b.role.id === "DIRECTOR").botConfig.hasKey, true);
    assert.equal(summaryAfterHydrate.bots.find((b) => b.role.id === "BUILDER-A").botConfig.hasKey, true);
    assert.equal(summaryAfterHydrate.bots.find((b) => b.role.id === "BUILDER-A").botConfig.keySource, "bot_dedicated");

    rt2.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("7. Traditional Film 22-Agent Roster, A2A Agent Cards, Live Workflow Graph & Preset Switch", async () => {
  const tmpHome = makeTempDir("hc-a2a-home-");
  const tmpProj = makeTempDir("hc-a2a-proj-");
  const prevHome = process.env.HC_HOME_DIR;
  process.env.HC_HOME_DIR = tmpHome;

  let d = null;
  try {
    // Default cinema-22 roster has WRITER + DIRECTOR + all 20 backyard-pov specialist agents
    const fullRoles = loadPackRoster("blender-pov", "cinema-22");
    assert.equal(fullRoles.length, 22);
    for (const id of [
      "WRITER",
      "DIRECTOR",
      "ASM",
      "SHELL",
      "EXTERIOR",
      "DOOR",
      "LIVING",
      "KITCHEN",
      "PROPS",
      "LAWN",
      "TREES",
      "PLANTS",
      "YARD",
      "HORIZON",
      "LIFE",
      "BODY",
      "BODYANIM",
      "CAMERA",
      "VISION",
      "LIGHT",
      "SOUND",
      "CRITIC",
    ]) {
      assert.ok(fullRoles.some((r) => r.id === id), `Missing film role ${id}`);
    }

    // WRITER script_gate fails before script/SCREENPLAY.md, passes after
    const writer = fullRoles.find((r) => r.id === "WRITER");
    assert.equal(checkCompletionGate(tmpProj, writer).ok, false);
    fs.mkdirSync(path.join(tmpProj, "script"), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, "script", "SCREENPLAY.md"), "# Film Screenplay\n", "utf-8");
    assert.equal(checkCompletionGate(tmpProj, writer).ok, true);

    d = await startHarnessDaemon({
      port: 0,
      projectRoot: tmpProj,
      auth: true,
      singleInstance: false,
      writeHostLock: false,
      persist: false,
      watchFiles: false,
      quiet: true,
    });
    assert.equal(d.status, "started");

    // Public A2A /.well-known/agent.json discovery
    const wkRes = await fetch(`${d.baseUrl}/.well-known/agent.json`);
    assert.equal(wkRes.status, 200);
    const wkJson = await wkRes.json();
    assert.equal(wkJson.agentsCount, 22);
    assert.equal(wkJson.capabilities.adversarialReviewLoop, true);

    // Authenticated /api/a2a/cards & /api/workflow
    const cardsRes = await fetch(`${d.baseUrl}/api/a2a/cards`, {
      headers: { Authorization: `Bearer ${d.token}` },
    });
    assert.equal(cardsRes.status, 200);
    const cardsJson = await cardsRes.json();
    assert.equal(cardsJson.cards.length, 22);

    const wfRes = await fetch(`${d.baseUrl}/api/workflow`, {
      headers: { Authorization: `Bearer ${d.token}` },
    });
    assert.equal(wfRes.status, 200);
    const wfJson = await wfRes.json();
    assert.equal(wfJson.workflow.preset, "cinema-22");
    assert.equal(wfJson.workflow.waves.length, 6);
    assert.equal(wfJson.workflow.waves[0].status, "done"); // script/SCREENPLAY.md exists!
    assert.equal(wfJson.workflow.nodes.length, 22);

    // Add custom bot & switch preset -> custom bot is preserved
    d.runtime.addBuilderBot({ id: "RAIN-FX", name: "雨景特效", areas: ["RAIN"] });
    const swRes = await fetch(`${d.baseUrl}/api/roster/preset`, {
      method: "POST",
      headers: { Authorization: `Bearer ${d.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "compact-7" }),
    });
    assert.equal(swRes.status, 200);
    const swJson = await swRes.json();
    assert.equal(swJson.preset, "compact-7");
    assert.equal(swJson.roster.bots.length, 8); // 7 compact + 1 custom RAIN-FX
    assert.ok(swJson.roster.bots.some((b) => b.role.id === "RAIN-FX"));
  } finally {
    if (d && d.status === "started") await d.close();
    if (prevHome === undefined) delete process.env.HC_HOME_DIR;
    else process.env.HC_HOME_DIR = prevHome;
    rmDirSafe(tmpHome);
    rmDirSafe(tmpProj);
  }
});

test("8. Concurrency guard: mid-run sendPrompt uses Pi steer() and abortBot detaches cleanly", async () => {
  const tmpProj = makeTempDir("hc-steer-");
  try {
    const rt = new CinemaHarnessRuntime(tmpProj, { persist: false, watchFiles: false, preset: "compact-7" });
    rt.updateModelConfig("high", { provider: "stepfun", modelId: "step-5", apiKey: "sk-test-steer-key" });

    const director = rt.bots.get("DIRECTOR");
    assert.ok(director);

    // 8a. Simulate an actively streaming Pi Agent -> sendPrompt MUST call steer() instead of colliding with prompt()
    const steeredMessages = [];
    let promptCalled = 0;
    let clearedQueues = 0;
    let aborted = 0;

    const fakeStreamingAgent = {
      state: {
        isStreaming: true,
        messages: [{ role: "user", content: "initial task", timestamp: Date.now() }],
      },
      steer(msg) {
        steeredMessages.push(msg);
      },
      prompt() {
        promptCalled += 1;
        return Promise.reject(new Error("Agent is already processing a prompt."));
      },
      waitForIdle() {
        return new Promise(() => {}); // intentionally hangs to test timeout/detach too
      },
      clearAllQueues() {
        clearedQueues += 1;
      },
      abort() {
        aborted += 1;
      },
      hasQueuedMessages() {
        return false;
      },
    };

    director.agent = fakeStreamingAgent;
    director.status = "working";

    const steerRes = await rt.sendPrompt("DIRECTOR", "先停下脚步，优先检查门框阴影");
    assert.equal(steerRes.ok, true);
    assert.equal(steerRes.queued, "steer");
    assert.equal(promptCalled, 0, "sendPrompt must NOT call prompt() while agent is actively streaming");
    assert.equal(steeredMessages.length, 1);
    assert.equal(steeredMessages[0].role, "user");
    assert.equal(steeredMessages[0].content, "先停下脚步，优先检查门框阴影");

    // 8b. abortBot MUST snapshot messages, detach bot.agent immediately, clear queues, and reset status to idle
    const didAbort = rt.abortBot("DIRECTOR");
    assert.equal(didAbort, true);
    assert.equal(director.agent, null, "abortBot must detach old Pi agent immediately to avoid post-abort races");
    assert.equal(director.status, "idle");
    assert.equal(clearedQueues, 1);
    assert.equal(aborted, 1);
    assert.equal(director.branches.get("main").messages.length, 1);

    rt.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("9. Deferred mid-turn rebuild, null-agent abort recovery, no ghost working dispatches, and per-wave progress telemetry", async () => {
  const tmpProj = makeTempDir("hc-progress-");
  try {
    fs.mkdirSync(path.join(tmpProj, "script"), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, "script", "SCREENPLAY.md"), "# Screenplay\n", "utf-8");

    const rt = new CinemaHarnessRuntime(tmpProj, {
      persist: false,
      watchFiles: false,
      preset: "compact-7",
      subBotExecutor: async (botId) => ({ ok: true, output: `Completed ${botId}` }),
    });

    const director = rt.bots.get("DIRECTOR");
    assert.ok(director);

    // 9a. Mid-turn updateBotConfig MUST NOT null bot.agent while status === "working"
    const sentinelAgent = {
      state: { isStreaming: true, messages: [] },
      clearAllQueues() {},
      abort() {},
    };
    director.agent = sentinelAgent;
    director.status = "working";
    director.workingStartedAt = Date.now() - 5000;

    const cfgRes = rt.updateBotConfig("DIRECTOR", {
      hasCustomModel: true,
      provider: "stepfun",
      modelId: "step-5",
      thinkingLevel: "xhigh",
    });
    assert.equal(cfgRes.ok, true);
    assert.equal(director.agent, sentinelAgent, "Mid-turn config update must preserve active bot.agent so agent_end is never dropped");
    assert.equal(director.pendingAgentRebuild, true, "Mid-turn config update must mark pendingAgentRebuild=true");

    // 9b. Even if bot.agent is somehow null while status === "working", abortBot MUST still recover status -> "idle"
    director.agent = null;
    director.status = "working";
    const recovered = rt.abortBot("DIRECTOR");
    assert.equal(recovered, true, "abortBot must recover stuck working bot even when bot.agent is null");
    assert.equal(director.status, "idle");
    assert.equal(director.pendingAgentRebuild, false);
    assert.equal(director.workingStartedAt, null);

    // 9c. Async dispatch that finishes BEFORE waitBots() MUST NOT appear as a ghost working bot
    const asyncRes = await rt.dispatchBot({
      botId: "CRITIC",
      task: "Quick check",
      async: true,
      autoRework: false,
    });
    assert.equal(asyncRes.ok && asyncRes.async, true);
    // Give microtask/promise loop a tick to settle without calling waitBots()
    await new Promise((r) => setTimeout(r, 40));

    const wf = rt.getWorkflowGraph(null);
    assert.equal(
      wf.summary.activeWorkingBots.length,
      0,
      "Settled async dispatch must not linger in activeWorkingBots before waitBots()",
    );
    assert.equal(wf.summary.activeDispatches, 0);
    assert.equal(typeof wf.summary.overallProgressPct, "number");
    assert.ok(wf.summary.overallProgressPct >= 0 && wf.summary.overallProgressPct <= 100);
    assert.equal(wf.waves.length, 6);
    assert.equal(wf.waves[0].progressPct, 100, "W0 with SCREENPLAY.md must report 100%");
    for (const w of wf.waves) {
      assert.ok(w.progressPct >= 0 && w.progressPct <= 100, `Wave ${w.code} progressPct must be 0..100`);
      assert.ok(typeof w.activeStepLabel === "string" && w.activeStepLabel.length > 0);
    }

    // Drain pendingDispatches cleanly
    await rt.waitBots([asyncRes.dispatchId]);
    rt.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("10. Context compaction strips dead thinking-only/aborted turns, folds old tool results, and slides cleanly on user boundaries", () => {
  const msgs = [];
  for (let i = 0; i < 45; i++) {
    msgs.push({ role: "user", content: `Turn ${i}: check area ${i}`, timestamp: 1000 + i * 10 });
    // Dead aborted turn should be stripped
    if (i === 5) {
      msgs.push({
        role: "assistant",
        stopReason: "aborted",
        errorMessage: "Request was aborted.",
        content: [],
        timestamp: 1000 + i * 10 + 1,
      });
    }
    // Thinking-only silent stop with leaked XML should be stripped
    if (i === 10) {
      msgs.push({
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "thinking", thinking: "hmm <tool_call_123><function=bash></function></tool_call_123>" }],
        timestamp: 1000 + i * 10 + 2,
      });
    }
    msgs.push({
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "thinking", thinking: `Long internal reasoning for turn ${i}`.repeat(20) },
        { type: "toolCall", id: `call_${i}`, name: "bash", arguments: { command: `echo ${i}` } },
      ],
      timestamp: 1000 + i * 10 + 3,
    });
    msgs.push({
      role: "toolResult",
      toolCallId: `call_${i}`,
      toolName: "bash",
      isError: false,
      content: [{ type: "text", text: `STDOUT_${i}_` + "X".repeat(3000) }],
      timestamp: 1000 + i * 10 + 4,
    });
    msgs.push({
      role: "assistant",
      stopReason: "stop",
      content: [
        { type: "thinking", thinking: `Final reasoning ${i}` },
        { type: "text", text: `Completed area ${i}.` },
      ],
      timestamp: 1000 + i * 10 + 5,
    });
  }

  const compacted = compactMessagesForLlm(msgs);
  assert.ok(compacted.length < msgs.length, "Long history must be compacted below raw length");
  assert.ok(compacted.length <= 100, `Compacted length (${compacted.length}) must stay <= 100`);
  assert.equal(compacted[0].role, "user", "Sliding window must start cleanly on a user turn");
  assert.equal(
    String(compacted[0].content).includes("上下文滑动窗口"),
    true,
    "First user message should carry a single-line sliding window note",
  );

  // Verify ZERO orphaned toolResults and ZERO aborted/empty-no-tool assistant messages
  for (let i = 0; i < compacted.length; i++) {
    const m = compacted[i];
    if (m.role === "toolResult") {
      assert.ok(i > 0, "toolResult must never be first message");
      const prev = compacted[i - 1];
      assert.ok(
        prev.role === "assistant" || prev.role === "toolResult",
        "toolResult must always follow assistant(toolCall) or sibling toolResult",
      );
    }
    if (m.role === "assistant") {
      assert.notEqual(m.stopReason, "aborted");
      const hasTextOrTool = (m.content || []).some(
        (b) => (b.type === "text" && b.text.trim()) || b.type === "toolCall",
      );
      assert.equal(hasTextOrTool, true, "Assistant turns in LLM context must have text or toolCall");
    }
  }

  // Older toolResult in compacted window should be folded, while latest toolResult stays intact
  const oldTool = compacted.find((m) => m.role === "toolResult");
  const lastTool = [...compacted].reverse().find((m) => m.role === "toolResult");
  assert.ok(oldTool && lastTool);
  assert.ok(oldTool.content[0].text.includes("已自动折叠"), "Older toolResult should be folded");
  assert.ok(lastTool.content[0].text.length > 2500, "Recent toolResult should remain full fidelity");

  // 10b. CRITICAL REGRESSION: A single active turn with 16 huge tool reads (>300KB) must NEVER
  // slice past its own user prompt or forget freshly-read files!
  const singleTurnHuge = [
    { role: "user", content: "Prior completed turn", timestamp: 100 },
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done prior." }], timestamp: 101 },
    { role: "user", content: "ACTIVE TASK: read 16 large files then build LIGHT", timestamp: 200 },
  ];
  for (let j = 0; j < 16; j++) {
    singleTurnHuge.push({
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: `big_${j}`, name: "read", arguments: { path: `file_${j}.py` } }],
      timestamp: 201 + j * 2,
    });
    singleTurnHuge.push({
      role: "toolResult",
      toolCallId: `big_${j}`,
      toolName: "read",
      isError: false,
      content: [{ type: "text", text: `FILE_${j}_BODY_` + "A".repeat(35_000) }],
      timestamp: 202 + j * 2,
    });
  }
  const activeKept = compactMessagesForLlm(singleTurnHuge);
  assert.equal(activeKept[0].role, "user");
  assert.equal(
    String(activeKept[0].content).includes("ACTIVE TASK: read 16 large files"),
    true,
    "Active turn user prompt MUST be preserved even when active turn exceeds MAX_LLM_HISTORY_CHARS",
  );
  assert.equal(
    activeKept.length,
    1 + 16 * 2,
    "ALL tool calls & results inside the active user turn MUST stay intact (zero amnesia)",
  );
});

test("11. Director dispatch concurrency pool, per-API-key concurrency probe (429 detection), and persistence", async () => {
  const tmpProj = makeTempDir("hc-conc-");
  try {
    let curInFlight = 0;
    let peakInFlight = 0;

    const rt = new CinemaHarnessRuntime(tmpProj, {
      persist: true,
      watchFiles: false,
      preset: "compact-7",
      maxConcurrentDispatches: 2,
      subBotExecutor: async (botId) => {
        curInFlight += 1;
        if (curInFlight > peakInFlight) peakInFlight = curInFlight;
        await new Promise((r) => setTimeout(r, 45));
        curInFlight -= 1;
        return { ok: true, output: `Finished ${botId}` };
      },
      concurrencyProbeExecutor: async ({ level, slotIndex }) => {
        await new Promise((r) => setTimeout(r, 8));
        // Simulate StepFun-style key cap of 4 concurrent requests
        if (level > 4 && slotIndex >= 4) {
          return {
            ok: false,
            rateLimited: true,
            latencyMs: 12,
            error: "429 request limited concurrency reached: current 5, limit 4",
          };
        }
        return { ok: true, latencyMs: 15 };
      },
    });

    // 11a. Fire 5 simultaneous async dispatches with maxConcurrentDispatches = 2
    const targets = ["BUILDER-A", "BUILDER-B", "BUILDER-C", "LIGHT", "SOUND"];
    const launched = [];
    for (const botId of targets) {
      const r = await rt.dispatchBot({
        botId,
        task: `Parallel task for ${botId}`,
        async: true,
        autoRework: false,
      });
      assert.equal(r.ok && r.async, true);
      launched.push(r.dispatchId);
    }

    const midSnap = rt.getConcurrencySnapshot();
    assert.equal(midSnap.maxConcurrentDispatches, 2);
    assert.ok(midSnap.queuedDispatches >= 1, "Excess dispatches beyond pool limit must queue cleanly");

    const results = await rt.waitBots(launched);
    assert.equal(results.length, 5);
    assert.equal(peakInFlight, 2, "Peak simultaneous sub-bots MUST never exceed maxConcurrentDispatches=2");
    const afterSnap = rt.getConcurrencySnapshot();
    assert.equal(afterSnap.activeDispatches, 0);
    assert.equal(afterSnap.queuedDispatches, 0);

    // 11b. Per-API-key ladder concurrency probe detects exact safe limit = 4 and stops on 5 (429)
    rt.upsertProviderProfile({
      id: "stepfun",
      mode: "builtin",
      baseUrl: "https://api.stepfun.com/v1",
      models: ["step-5"],
      apiKey: "sk-probe-test-key-9999",
    });

    const probe = await rt.testModelConcurrency({
      provider: "stepfun",
      modelId: "step-5",
      maxProbe: 6,
      stopOnRateLimit: true,
      autoApply: true,
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.maxSafeConcurrency, 4, "Must identify exact pre-429 safe concurrency ceiling");
    assert.equal(probe.recommendedDispatchConcurrency, 3, "Must reserve 1 slot for Director");
    assert.deepEqual(probe.testedLevels, [1, 2, 3, 4, 5], "Must stop climbing once level 5 hits 429");
    assert.equal(probe.steps[4].rateLimited, 1);
    assert.equal(probe.keyFingerprint.includes("9999"), true);
    assert.equal(probe.keyFingerprint.includes("sk-probe-test-key-9999"), false, "Must NEVER expose full raw API key");

    // 11c. Auto-applied provider limit & updated director concurrency persist cleanly across restart
    rt.updateConcurrencyConfig({ maxConcurrentDispatches: probe.recommendedDispatchConcurrency });
    assert.equal(rt.getConcurrencySnapshot().providerLimits.stepfun, 4);
    assert.equal(rt.getConcurrencySnapshot().maxConcurrentDispatches, 3);
    rt.persistNow();
    rt.dispose();

    const rt2 = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false, preset: "compact-7" });
    const restored = rt2.getConcurrencySnapshot();
    assert.equal(restored.maxConcurrentDispatches, 3, "Director concurrency limit must persist in SQLite");
    assert.equal(restored.providerLimits.stepfun, 4, "Provider key concurrency limit must persist in SQLite");
    rt2.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("12. P1-1: Never swallow stopReason=error (451), unload prior-turn images, and reject stale CRITIC SCOREBOARD", async () => {
  const tmpProj = makeTempDir("hc-p1-critic-");
  try {
    // 12a. inspectPiTurnOutcome catches Pi stopReason="error" (451) + extracts read image paths
    const turnMsgs = [
      { role: "user", content: "Old completed turn", timestamp: 100 },
      { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Old ok" }], timestamp: 101 },
      { role: "user", content: "Fresh v5 audit", timestamp: 200 },
      {
        role: "toolResult",
        toolCallId: "tc_img",
        toolName: "read",
        details: { path: "stills/ASM/xujiahui_exit_refs/exit_12.jpg", kind: "image" },
        content: [
          { type: "text", text: "Loaded image stills/ASM/xujiahui_exit_refs/exit_12.jpg (80 KB)" },
          { type: "image", data: "FAKEB64DATA", mimeType: "image/jpeg" },
        ],
        isError: false,
        timestamp: 201,
      },
      {
        role: "assistant",
        stopReason: "error",
        errorMessage: "451 The content you provided or machine outputted is blocked.",
        content: [],
        timestamp: 202,
      },
    ];
    const outcome = inspectPiTurnOutcome(turnMsgs, 2);
    assert.equal(outcome.failed, true);
    assert.equal(outcome.stopReason, "error");
    assert.equal(isContentFilterError(outcome.errorMessage), true);
    assert.deepEqual(outcome.readImagePaths, ["stills/ASM/xujiahui_exit_refs/exit_12.jpg"]);

    // 12b. compactMessagesForLlm unloads prior-turn image base64 & collapses orphaned failed user turns,
    //      while keeping images read inside the active turn intact!
    const poisonedHistory = [
      ...turnMsgs,
      { role: "user", content: "Retry 1 (also died with 451)", timestamp: 300 },
      { role: "assistant", stopReason: "error", errorMessage: "451 blocked", content: [], timestamp: 301 },
      { role: "user", content: "Current clean v5 audit", timestamp: 400 },
      {
        role: "toolResult",
        toolCallId: "tc_new",
        toolName: "read",
        details: { path: "stills/ASM/v5_final/sheet.jpg", kind: "image" },
        content: [
          { type: "text", text: "Loaded image stills/ASM/v5_final/sheet.jpg (120 KB)" },
          { type: "image", data: "FRESH_ACTIVE_TURN_IMG", mimeType: "image/jpeg" },
        ],
        isError: false,
        timestamp: 401,
      },
    ];
    const cleaned = compactMessagesForLlm(poisonedHistory);
    const serialized = JSON.stringify(cleaned);
    assert.equal(serialized.includes("FAKEB64DATA"), false, "Prior-turn image base64 MUST be unloaded to prevent 451 poisoning");
    assert.equal(serialized.includes("FRESH_ACTIVE_TURN_IMG"), true, "Active-turn image MUST stay intact");
    assert.equal(serialized.includes("Retry 1 (also died with 451)"), false, "Orphaned failed user turn MUST be collapsed");

    // 12c. checkCompletionGate rejects stale SCOREBOARD.md (2 hours old) and passes fresh APPROVE_FOR_FREEZE
    const criticRole = DEFAULT_ROSTER.find((r) => r.id === "CRITIC");
    assert.ok(criticRole);
    fs.mkdirSync(path.join(tmpProj, "review"), { recursive: true });
    const notesPath = path.join(tmpProj, "review", "NOTES.md");
    const scorePath = path.join(tmpProj, "review", "SCOREBOARD.md");
    fs.writeFileSync(notesPath, "# v4 Notes\n", "utf-8");
    fs.writeFileSync(scorePath, "# v4 Scoreboard\nVERDICT: BLOCK_FREEZE\n", "utf-8");
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
    fs.utimesSync(notesPath, twoHoursAgo, twoHoursAgo);
    fs.utimesSync(scorePath, twoHoursAgo, twoHoursAgo);

    const staleGate = checkCompletionGate(tmpProj, criticRole, { minUpdatedAtMs: Date.now() });
    assert.equal(staleGate.ok, false, "Stale 2-hour-old SCOREBOARD.md MUST NOT pass a fresh CRITIC dispatch");
    assert.equal(staleGate.code, "COMPLETION_GATE_STALE");
    assert.equal(staleGate.details?.verdict, "BLOCK_FREEZE");

    // 12d. dispatchBot surfaces SUBBOT_EXECUTION_FAILED (never COMPLETION_GATE_PASSED) when sub-bot fails,
    //      and rejects stale SCOREBOARD when sub-bot skips updating it, then passes once freshly updated
    let attemptNum = 0;
    const rt = new CinemaHarnessRuntime(tmpProj, {
      persist: false,
      watchFiles: false,
      preset: "compact-7",
      subBotExecutor: async (_botId, prompt) => {
        attemptNum += 1;
        if (attemptNum === 1) {
          return { ok: false, output: "", error: "451 The content you provided or machine outputted is blocked." };
        }
        if (attemptNum === 2) {
          // Pretend bot replied without touching the 2-hour-old SCOREBOARD.md
          return { ok: true, output: "Looked at files without updating scoreboard." };
        }
        // Rework round updates SCOREBOARD.md freshly with APPROVE_FOR_FREEZE
        assert.equal(prompt.includes("陈旧审片文件"), true);
        fs.writeFileSync(scorePath, "# v5 Scoreboard\nVERDICT: APPROVE_FOR_FREEZE\n", "utf-8");
        return { ok: true, output: "v5 终审通过：APPROVE_FOR_FREEZE" };
      },
    });

    const failDsp = await rt.dispatchBot({ botId: "CRITIC", task: "v5 终审 (触发 451)", autoRework: false });
    assert.equal(failDsp.ok, true);
    assert.equal(failDsp.result.ok, false);
    assert.equal(failDsp.result.gateOk, false, "Failed sub-bot must NEVER report gateOk=true");
    assert.equal(failDsp.result.gateCode, "SUBBOT_EXECUTION_FAILED");
    assert.equal(String(failDsp.result.error || "").includes("451"), true);

    const staleThenFresh = await rt.dispatchBot({
      botId: "CRITIC",
      task: "v5 终审 (陈旧打回后更新)",
      autoRework: true,
      maxReworkRounds: 2,
    });
    assert.equal(staleThenFresh.ok, true);
    assert.equal(staleThenFresh.result.attempts, 2, "Stale SCOREBOARD must trigger auto-rework round 2");
    assert.equal(staleThenFresh.result.ok, true);
    assert.equal(staleThenFresh.result.gateCode, "COMPLETION_GATE_PASSED");
    assert.equal(staleThenFresh.result.gateReason.includes("APPROVE_FOR_FREEZE"), true);

    rt.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("15. Incremental SQLite persistence avoids full-DB rewrites and truncates WAL on dispose", () => {
  const tmpProj = makeTempDir("hc-inc-sqlite-");
  try {
    const rt = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false, preset: "compact-7" });
    const dirBot = rt.bots.get("DIRECTOR");
    const lightBot = rt.bots.get("LIGHT");
    assert.ok(dirBot && lightBot);

    dirBot.branches.get("main").messages.push({
      role: "user",
      content: "DIRECTOR_HEAVY_HISTORY_SENTINEL_" + "Z".repeat(4096),
      timestamp: 1000,
    });
    rt.persistNow();

    // Install audit triggers in SQLite to prove incremental writes NEVER delete or rewrite untouched bots/branches!
    const dbFile = sqliteDbPath(tmpProj);
    const auditDb = new DatabaseSync(dbFile);
    auditDb.exec(`
      CREATE TABLE _audit_ops (op TEXT, target TEXT);
      CREATE TRIGGER _tr_branches_del AFTER DELETE ON branches
      BEGIN INSERT INTO _audit_ops VALUES ('branch_delete', OLD.bot_id); END;
      CREATE TRIGGER _tr_branches_upd AFTER UPDATE ON branches
      BEGIN INSERT INTO _audit_ops VALUES ('branch_update', NEW.bot_id); END;
      CREATE TRIGGER _tr_events_del AFTER DELETE ON events
      BEGIN INSERT INTO _audit_ops VALUES ('event_delete', OLD.bot_id); END;
    `);
    auditDb.close();

    // Emit routine events on LIGHT and flush incrementally (no messages_json rewrite!)
    lightBot.costUsd = 0.1234;
    rt.testGuardrail("LIGHT", "path_violation");
    rt.flushDirtyPersist();

    const checkDb = new DatabaseSync(dbFile, { readOnly: true });
    const opsAfterEvent = checkDb.prepare("SELECT * FROM _audit_ops").all();
    const lightRow = checkDb.prepare("SELECT cost_usd FROM bots WHERE id = 'LIGHT'").get();
    const lightEvents = checkDb.prepare("SELECT count(*) as n FROM events WHERE bot_id = 'LIGHT'").get();
    const dirBranch = checkDb.prepare("SELECT messages_json FROM branches WHERE bot_id = 'DIRECTOR'").get();
    checkDb.close();

    assert.equal(
      opsAfterEvent.some((o) => o.op === "branch_delete" || o.op === "branch_update"),
      false,
      `Routine event persist must NEVER delete/rewrite branches (saw: ${JSON.stringify(opsAfterEvent)})`,
    );
    assert.equal(
      opsAfterEvent.some((o) => o.op === "event_delete"),
      false,
      "Routine event persist (<300 events) must NEVER delete existing events",
    );
    assert.equal(Number(lightRow.cost_usd.toFixed(4)), 0.1234);
    assert.ok(lightEvents.n >= 2);
    assert.equal(dirBranch.messages_json.includes("DIRECTOR_HEAVY_HISTORY_SENTINEL_"), true);

    // Custom bot add + remove updates ONLY that bot without wiping others
    const added = rt.addBuilderBot({ id: "TEMP-BOT", name: "临时测试", areas: ["TEMP"] });
    assert.equal(added.ok, true);
    const removed = rt.removeBot("TEMP-BOT");
    assert.equal(removed.ok, true);

    // dispose() runs PRAGMA wal_checkpoint(TRUNCATE) so WAL does not stay bloated on disk
    rt.dispose();
    const walPath = `${dbFile}-wal`;
    if (fs.existsSync(walPath)) {
      assert.equal(fs.statSync(walPath).size, 0, "WAL file must be truncated to 0 bytes after clean dispose()");
    }

    // Fresh runtime restores both DIRECTOR sentinel and LIGHT incremental updates
    const rt2 = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false, preset: "compact-7" });
    assert.equal(rt2.bots.has("TEMP-BOT"), false);
    assert.equal(Number(rt2.bots.get("LIGHT").costUsd.toFixed(4)), 0.1234);
    assert.equal(
      JSON.stringify(rt2.bots.get("DIRECTOR").branches.get("main").messages).includes("DIRECTOR_HEAVY_HISTORY_SENTINEL_"),
      true,
    );
    rt2.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("16. Active-turn image cap, duplicate-read dedup, turn loop breaker, and 429 exponential backoff retry", async () => {
  // 16a. Active-turn multimodal cap (keeps latest ACTIVE_TURN_MAX_LIVE_IMAGES, unloads earlier active-turn images)
  //      + duplicate text read deduplication
  const msgs = [{ role: "user", content: "Inspect 6 renders and edit script", timestamp: 100 }];
  for (let i = 0; i < 6; i++) {
    msgs.push({
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: `img_${i}`, name: "read", arguments: { path: `stills/f000${i}.jpg` } }],
      timestamp: 101 + i * 2,
    });
    msgs.push({
      role: "toolResult",
      toolCallId: `img_${i}`,
      toolName: "read",
      details: { path: `stills/f000${i}.jpg`, kind: "image" },
      content: [
        { type: "text", text: `Loaded image stills/f000${i}.jpg` },
        { type: "image", data: `BASE64_PAYLOAD_${i}`, mimeType: "image/jpeg" },
      ],
      isError: false,
      timestamp: 102 + i * 2,
    });
  }
  // Duplicate text read of CONTRACT.md twice inside the active turn
  msgs.push(
    {
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "rd_1", name: "read", arguments: { path: "CONTRACT.md" } }],
      timestamp: 200,
    },
    {
      role: "toolResult",
      toolCallId: "rd_1",
      toolName: "read",
      details: { path: "CONTRACT.md", length: 5000 },
      content: [{ type: "text", text: "OLD_CONTRACT_COPY_" + "A".repeat(3000) }],
      isError: false,
      timestamp: 201,
    },
    {
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "rd_2", name: "read", arguments: { path: "CONTRACT.md" } }],
      timestamp: 202,
    },
    {
      role: "toolResult",
      toolCallId: "rd_2",
      toolName: "read",
      details: { path: "CONTRACT.md", length: 5000 },
      content: [{ type: "text", text: "NEW_CONTRACT_COPY_" + "B".repeat(3000) }],
      isError: false,
      timestamp: 203,
    },
  );

  const compacted = compactMessagesForLlm(msgs);
  const dump = JSON.stringify(compacted);
  for (let i = 0; i < 6 - ACTIVE_TURN_MAX_LIVE_IMAGES; i++) {
    assert.equal(dump.includes(`BASE64_PAYLOAD_${i}`), false, `Older active-turn image #${i} must be unloaded`);
  }
  for (let i = 6 - ACTIVE_TURN_MAX_LIVE_IMAGES; i < 6; i++) {
    assert.equal(dump.includes(`BASE64_PAYLOAD_${i}`), true, `Latest active-turn image #${i} must remain intact`);
  }
  assert.equal(dump.includes("OLD_CONTRACT_COPY_"), false, "Superseded duplicate read(CONTRACT.md) must be deduplicated");
  assert.equal(dump.includes("NEW_CONTRACT_COPY_"), true, "Latest read(CONTRACT.md) must stay full fidelity");

  // 16b. Per-turn tool step breaker & consecutive same-read loop guard
  const loopState = { turnToolCallCount: 0, consecutiveReadCounts: new Map() };
  assert.equal(evaluateTurnLoopGuard(loopState, "read", { path: "CONTRACT.md" }, 10, 3).ok, true);
  assert.equal(evaluateTurnLoopGuard(loopState, "read", { path: "CONTRACT.md" }, 10, 3).ok, true);
  assert.equal(evaluateTurnLoopGuard(loopState, "read", { path: "CONTRACT.md" }, 10, 3).ok, true);
  const dupBlocked = evaluateTurnLoopGuard(loopState, "read", { path: "CONTRACT.md" }, 10, 3);
  assert.equal(dupBlocked.ok, false);
  assert.equal(dupBlocked.code, "DUPLICATE_READ_LOOP");

  // Running edit/bash clears consecutive read counts so verifying an edited file succeeds
  assert.equal(evaluateTurnLoopGuard(loopState, "edit", { path: "work/LIGHT/build.py" }, 10, 3).ok, true);
  assert.equal(evaluateTurnLoopGuard(loopState, "read", { path: "CONTRACT.md" }, 10, 3).ok, true);

  // Exceeding per-turn maxToolCalls triggers TURN_STEP_LIMIT_EXCEEDED
  const tightState = { turnToolCallCount: 0, consecutiveReadCounts: new Map() };
  assert.equal(evaluateTurnLoopGuard(tightState, "bash", { command: "echo 1" }, 2, 3).ok, true);
  assert.equal(evaluateTurnLoopGuard(tightState, "bash", { command: "echo 2" }, 2, 3).ok, true);
  const stepBlocked = evaluateTurnLoopGuard(tightState, "bash", { command: "echo 3" }, 2, 3);
  assert.equal(stepBlocked.ok, false);
  assert.equal(stepBlocked.code, "TURN_STEP_LIMIT_EXCEEDED");

  // 16c. Retry classification & Retry-After parsing
  assert.equal(isTransientRetryableError("429 request limited TPM reached, current: 8588965, limit: 8000000"), true);
  assert.equal(isTransientRetryableError("429 request limited concurrency reached, current: 6, limit: 5"), true);
  assert.equal(isTransientRetryableError("terminated"), true);
  assert.equal(isTransientRetryableError("503 Service Unavailable"), true);
  assert.equal(isTransientRetryableError("451 The content you provided or machine outputted is blocked."), false);
  assert.equal(isTransientRetryableError("401 Incorrect API key provided"), false);
  assert.equal(parseRetryAfterMs("Rate limit exceeded, retry-after: 2s"), 2000);

  // 16d. createRetryingStream retries 429 twice and succeeds cleanly on attempt 3
  const baseMsg = {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "stepfun",
    model: "step-5",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
  let attempts = 0;
  const retryNotices = [];
  const sOk = createRetryingStream(
    () => {
      attempts += 1;
      const inner = createAssistantMessageEventStream();
      queueMicrotask(() => {
        if (attempts <= 2) {
          const errMsg = { ...baseMsg, stopReason: "error", errorMessage: "429 request limited concurrency reached" };
          inner.push({ type: "start", partial: baseMsg });
          inner.push({ type: "error", reason: "error", error: errMsg });
          inner.end(errMsg);
        } else {
          const okMsg = { ...baseMsg, content: [{ type: "text", text: "Recovered cleanly!" }], stopReason: "stop" };
          inner.push({ type: "start", partial: baseMsg });
          inner.push({ type: "text_delta", contentIndex: 0, delta: "Recovered cleanly!", partial: okMsg });
          inner.push({ type: "done", reason: "stop", message: okMsg });
          inner.end(okMsg);
        }
      });
      return inner;
    },
    {
      model: { api: "openai-completions", provider: "stepfun", id: "step-5" },
      maxRetries: 3,
      baseDelayMs: 10,
      maxDelayMs: 40,
      onRetry: (info) => retryNotices.push(info),
    },
  );
  const eventsOk = [];
  for await (const ev of sOk) eventsOk.push(ev.type);
  const finalOk = await sOk.result();
  assert.equal(attempts, 3);
  assert.equal(retryNotices.length, 2);
  assert.deepEqual(eventsOk, ["start", "text_delta", "done"], "No error event must leak on recovered retry");
  assert.equal(finalOk.stopReason, "stop");

  // 16e. Non-retryable 451 fails immediately on attempt 1 with zero retries
  let attempts451 = 0;
  const s451 = createRetryingStream(
    () => {
      attempts451 += 1;
      const inner = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const errMsg = { ...baseMsg, stopReason: "error", errorMessage: "451 The content you provided is blocked." };
        inner.push({ type: "start", partial: baseMsg });
        inner.push({ type: "error", reason: "error", error: errMsg });
        inner.end(errMsg);
      });
      return inner;
    },
    { maxRetries: 3, baseDelayMs: 10 },
  );
  const final451 = await s451.result();
  assert.equal(attempts451, 1, "451 content filter must NOT be retried");
  assert.equal(final451.stopReason, "error");
});

test("17. Guardrail hardening: DIRECTOR render/APPROVED lock, Command Fence false-positive fixes, and blender/audio staleness", async () => {
  const tmpProj = makeTempDir("hc-guard-harden-");
  try {
    const compactRoster = loadPackRoster("blender-pov", "compact-7");
    const director = compactRoster.find((r) => r.id === "DIRECTOR");
    const light = compactRoster.find((r) => r.id === "LIGHT");
    const builderA = compactRoster.find((r) => r.id === "BUILDER-A");
    const sound = compactRoster.find((r) => r.id === "SOUND");
    assert.ok(director && light && builderA && sound);

    // 17a. Even DIRECTOR is blocked from writing render/APPROVED via write/edit or bash
    assert.equal(checkPathFence(tmpProj, director, "render/APPROVED").code, "PATH_FENCE_APPROVAL_LOCK");
    assert.equal(checkPathFence(tmpProj, director, "render/DELIVERY.md").ok, true);
    assert.equal(checkCommandFence(director, "echo ok > render/APPROVED").code, "COMMAND_FENCE_APPROVAL_LOCK");
    assert.equal(checkCommandFence(director, "Set-Content -Path render\\APPROVED -Value ok").code, "COMMAND_FENCE_APPROVAL_LOCK");
    assert.equal(checkCommandFence(director, "Test-Path render\\APPROVED").ok, true);

    // 17b. Command Fence eliminates false positives while still catching real bare Blender calls
    assert.equal(
      checkCommandFence(
        light,
        `powershell.exe -NoProfile -Command "$ErrorActionPreference='Continue'; & '.\\venv\\Scripts\\python.exe' 'tools\\q.py' gpu -- blender -b -Y --factory-startup --python core\\assemble.py -- --frames 1"`,
      ).ok,
      true,
      "Quoted 'tools\\q.py' gpu in PowerShell must be allowed",
    );
    assert.equal(
      checkCommandFence(
        director,
        `powershell -NoProfile -Command "Get-Process blender -ErrorAction SilentlyContinue"`,
      ).ok,
      true,
      "Read-only Get-Process blender inspection must be allowed",
    );
    assert.equal(
      checkCommandFence(
        director,
        `.\\venv\\Scripts\\python.exe -c "# inspect blender camera\nprint('ok')"`,
      ).ok,
      true,
      "Benign inline python mentioning blender in comments/strings must be allowed",
    );
    assert.equal(checkCommandFence(director, `echo checking blender pipeline`).ok, true);

    // Real bypasses MUST still be blocked!
    assert.equal(
      checkCommandFence(light, `"C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe" -b -Y --python work\\LIGHT\\build.py`).code,
      "COMMAND_FENCE_BYPASS_QUEUE",
    );
    assert.equal(
      checkCommandFence(light, `cd work && blender -b -Y --python LIGHT\\build.py`).code,
      "COMMAND_FENCE_BYPASS_QUEUE",
    );
    assert.equal(
      checkCommandFence(light, `python -c "import subprocess; subprocess.run(['blender', '-b', '-Y'])"`).code,
      "COMMAND_FENCE_BYPASS_QUEUE",
    );

    // 17c. blender_check & audio_check reject stale check reports / spectrograms older than source assets
    fs.mkdirSync(path.join(tmpProj, "publish"), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, "board", "check"), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, "audio"), { recursive: true });

    const oldTime = new Date(Date.now() - 120_000);
    const freshTime = new Date(Date.now() - 5_000);
    for (const area of builderA.areas) {
      const bp = path.join(tmpProj, "publish", `${area}.blend`);
      const cp = path.join(tmpProj, "board", "check", `${area}.txt`);
      fs.writeFileSync(bp, "BLENDER_V2", "utf-8");
      fs.writeFileSync(cp, "SUMMARY: 0 FAIL, 0 WARN\n", "utf-8");
      fs.utimesSync(bp, freshTime, freshTime);
      fs.utimesSync(cp, oldTime, oldTime); // stale check report!
    }
    const staleBlendGate = checkCompletionGate(tmpProj, builderA);
    assert.equal(staleBlendGate.ok, false);
    assert.equal(staleBlendGate.code, "COMPLETION_GATE_STALE");

    // Refresh check reports -> passes
    for (const area of builderA.areas) {
      const cp = path.join(tmpProj, "board", "check", `${area}.txt`);
      fs.utimesSync(cp, freshTime, freshTime);
    }
    assert.equal(checkCompletionGate(tmpProj, builderA).ok, true);

    // Stale audio spectrogram older than mix.wav -> COMPLETION_GATE_STALE
    const wavPath = path.join(tmpProj, "audio", "mix.wav");
    const specPath = path.join(tmpProj, "audio", "mix_spec.png");
    fs.writeFileSync(wavPath, "RIFF_WAV", "utf-8");
    fs.writeFileSync(specPath, "PNG_SPEC", "utf-8");
    fs.utimesSync(wavPath, freshTime, freshTime);
    fs.utimesSync(specPath, oldTime, oldTime);
    const staleAudioGate = checkCompletionGate(tmpProj, sound);
    assert.equal(staleAudioGate.ok, false);
    assert.equal(staleAudioGate.code, "COMPLETION_GATE_STALE");

    fs.utimesSync(specPath, freshTime, freshTime);
    assert.equal(checkCompletionGate(tmpProj, sound).ok, true);

    // 17d. Empty-output sub-bot dispatch touching zero files MUST be rejected as COMPLETION_GATE_STALE
    const rt = new CinemaHarnessRuntime(tmpProj, {
      persist: false,
      watchFiles: false,
      preset: "compact-7",
      subBotExecutor: async () => ({ ok: true, output: "" }),
    });
    const ghostDsp = await rt.dispatchBot({
      botId: "BUILDER-A",
      task: "Rebuild SHELL",
      autoRework: false,
    });
    assert.equal(ghostDsp.ok, true);
    assert.equal(ghostDsp.result.ok, false);
    assert.equal(ghostDsp.result.gateCode, "COMPLETION_GATE_STALE");
    rt.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("18. project-state fixes: film.width/height, honest null audio telemetry, dynamic comparePairs, and .slots lock probe", async () => {
  const tmpProj = makeTempDir("hc-projstate-");
  try {
    fs.writeFileSync(
      path.join(tmpProj, "config.json"),
      JSON.stringify({
        project_name: "custom-metro-film",
        film: { fps: 30, frames: 600, width: 2560, height: 1440 },
        scene_areas: ["PLATFORM", "STREET"],
      }),
      "utf-8",
    );
    fs.mkdirSync(path.join(tmpProj, "audio"), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, "audio", "mix.wav"), "RIFF_AUDIO", "utf-8");

    // Dynamic compare pairs (no backyard-house reference files present)
    fs.mkdirSync(path.join(tmpProj, "stills", "greybox"), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, "stills", "ASM", "v5_final"), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, "stills", "greybox", "sheet.jpg"), "JPG", "utf-8");
    fs.writeFileSync(path.join(tmpProj, "stills", "greybox", "f0001.jpg"), "JPG", "utf-8");
    fs.writeFileSync(path.join(tmpProj, "stills", "ASM", "v5_final", "sheet.jpg"), "JPG", "utf-8");
    fs.writeFileSync(path.join(tmpProj, "stills", "ASM", "v5_final", "f0001.jpg"), "JPG", "utf-8");

    // Unlocked leftover .slots/gpu0.lock file MUST report gpuLocked=false
    fs.mkdirSync(path.join(tmpProj, ".slots"), { recursive: true });
    const gpuLockPath = path.join(tmpProj, ".slots", "gpu0.lock");
    fs.writeFileSync(gpuLockPath, "", "utf-8");

    const snap1 = await inspectProject(tmpProj);
    assert.equal(snap1.film.width, 2560, "Must read film.width directly when film.resolution is absent");
    assert.equal(snap1.film.height, 1440, "Must read film.height directly when film.resolution is absent");
    assert.equal(snap1.audio.lufs, null, "Must NEVER fabricate hardcoded -16.00 LUFS when unmeasured");
    assert.equal(snap1.audio.truePeak, null, "Must NEVER fabricate hardcoded -4.82 dBTP when unmeasured");
    assert.equal(snap1.queue.gpuLocked, false, "Unlocked leftover .slots/gpu0.lock must report false");
    assert.ok(
      snap1.comparePairs.some((cp) => cp.rightRel === "stills/ASM/v5_final/sheet.jpg"),
      "Dynamic comparePairs must pair greybox sheet with latest ASM round sheet on custom projects",
    );
    assert.ok(
      snap1.comparePairs.some((cp) => cp.rightRel === "stills/ASM/v5_final/f0001.jpg"),
      "Dynamic comparePairs must pair matching keyframes on custom projects",
    );

    // Once real measured audio telemetry exists in review/SCOREBOARD.md, inspectProject extracts it
    fs.mkdirSync(path.join(tmpProj, "review"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpProj, "review", "SCOREBOARD.md"),
      "Audio: -15.40 LUFS, -2.10 dBTP\n",
      "utf-8",
    );
    const snap2 = await inspectProject(tmpProj);
    assert.equal(snap2.audio.lufs, "-15.40 LUFS");
    assert.equal(snap2.audio.truePeak, "-2.10 dBTP");

    // Live Windows OS byte-0 lock probe using Win32 LockFile (same OS lock primitive as Python msvcrt.locking in tools/q.py)
    if (process.platform === "win32") {
      const { spawn } = await import("node:child_process");
      const psScript = [
        "$fs = [System.IO.File]::Open($env:HC_LOCK_TEST_PATH, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::ReadWrite)",
        "$fs.Lock(0, 1)",
        "[Console]::Out.WriteLine('LOCKED')",
        "[Console]::Out.Flush()",
        "Start-Sleep -Milliseconds 700",
        "$fs.Unlock(0, 1)",
        "$fs.Close()",
      ].join("; ");
      const lockedOk = await new Promise((resolve) => {
        const child = spawn("powershell.exe", ["-NoProfile", "-Command", psScript], {
          env: { ...process.env, HC_LOCK_TEST_PATH: gpuLockPath },
          windowsHide: true,
        });
        let sawLocked = false;
        let probeWhileLocked = null;
        child.stdout?.on("data", (buf) => {
          if (!sawLocked && String(buf).includes("LOCKED")) {
            sawLocked = true;
            probeWhileLocked = isQueueKindLocked(tmpProj, "gpu");
          }
        });
        child.on("error", () => resolve(null));
        child.on("close", () => {
          if (!sawLocked) resolve(null);
          else resolve({ probeWhileLocked, probeAfterRelease: isQueueKindLocked(tmpProj, "gpu") });
        });
      });
      assert.ok(lockedOk, "Windows Win32 LockFile probe child process must run");
      assert.equal(lockedOk.probeWhileLocked, true, "Active .slots/gpu0.lock OS byte lock must be detected as locked");
      assert.equal(lockedOk.probeAfterRelease, false, "Released .slots/gpu0.lock must return to unlocked");
    }
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("19. Dynamic config.json scene_areas roster sync (auto-sync, compact packing, work preservation, HTTP endpoint)", async () => {
  const tmpHome = makeTempDir("hc-sync-home-");
  const tmpProj = makeTempDir("hc-sync-proj-");
  const prevHome = process.env.HC_HOME_DIR;
  process.env.HC_HOME_DIR = tmpHome;

  let d = null;
  try {
    const metroAreas = ["PLATFORM", "ESCALATOR", "CONCOURSE", "GATES", "EXIT10", "STREET", "RAIN", "LIGHT"];
    fs.writeFileSync(
      path.join(tmpProj, "config.json"),
      JSON.stringify({ project_name: "xujiahui-metro", scene_areas: metroAreas, film: { fps: 30, frames: 600 } }),
      "utf-8",
    );

    // 19a. Fresh project with custom scene_areas auto-aligns roster without 14 unused house/garden bots
    const rt = new CinemaHarnessRuntime(tmpProj, { persist: false, watchFiles: false, preset: "cinema-22" });
    for (const area of metroAreas) {
      const owner = Array.from(rt.bots.values()).find((b) => b.role.areas.includes(area));
      assert.ok(owner, `Every project scene_area (${area}) must have an assigned bot`);
      assert.equal(
        checkPathFence(tmpProj, owner.role, `work/${area}/build.py`).ok,
        true,
        `Synced bot for ${area} must be allowed to write work/${area}/build.py`,
      );
    }
    assert.equal(rt.bots.has("KITCHEN"), false, "Unused template bot KITCHEN must be pruned on custom project");
    assert.equal(rt.bots.has("LAWN"), false, "Unused template bot LAWN must be pruned on custom project");
    assert.equal(rt.bots.has("DIRECTOR"), true);
    assert.equal(rt.bots.has("CRITIC"), true);

    // 19b. Bots with real cost/history are NEVER silently pruned during sync
    const platformBot = rt.bots.get("PLATFORM");
    assert.ok(platformBot);
    platformBot.costUsd = 0.42;

    // 19c. Compact mode packs 7 non-LIGHT areas into BUILDER-A..D cleanly while preserving PLATFORM (has cost)
    const compactSync = rt.syncRosterToProjectAreas({ mode: "compact", persist: false });
    assert.equal(compactSync.ok, true);
    assert.deepEqual(rt.bots.get("BUILDER-A").role.areas, ["PLATFORM", "ESCALATOR"]);
    assert.deepEqual(rt.bots.get("BUILDER-B").role.areas, ["CONCOURSE", "GATES"]);
    assert.deepEqual(rt.bots.get("BUILDER-C").role.areas, ["EXIT10", "STREET"]);
    assert.deepEqual(rt.bots.get("BUILDER-D").role.areas, ["RAIN"]);
    assert.equal(rt.bots.has("PLATFORM"), true, "Bot with real costUsd > 0 must never be pruned");
    assert.equal(
      checkPathFence(tmpProj, rt.bots.get("BUILDER-C").role, "work/STREET/build.py").ok,
      true,
    );
    rt.dispose();

    // 19d. HTTP POST /api/roster/sync-areas endpoint works end-to-end
    d = await startHarnessDaemon({
      port: 0,
      projectRoot: tmpProj,
      auth: true,
      singleInstance: false,
      writeHostLock: false,
      persist: false,
      watchFiles: false,
      quiet: true,
    });
    assert.equal(d.status, "started");
    const res = await fetch(`${d.baseUrl}/api/roster/sync-areas`, {
      method: "POST",
      headers: { Authorization: `Bearer ${d.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "compact" }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.ok(json.roster.bots.some((b) => b.role.id === "BUILDER-D" && b.role.areas.includes("RAIN")));
  } finally {
    if (d && d.status === "started") await d.close();
    if (prevHome === undefined) delete process.env.HC_HOME_DIR;
    else process.env.HC_HOME_DIR = prevHome;
    rmDirSafe(tmpHome);
    rmDirSafe(tmpProj);
  }
});

test("20. Phase 2 greybox MP4 previs & human board/GREYBOX_APPROVED gate blocks Phase 3 builders until signed", async () => {
  const tmpHome = makeTempDir("hc-gb-home-");
  const tmpProj = makeTempDir("hc-gb-proj-");
  const prevHome = process.env.HC_HOME_DIR;
  process.env.HC_HOME_DIR = tmpHome;

  let d = null;
  try {
    fs.writeFileSync(
      path.join(tmpProj, "config.json"),
      JSON.stringify({ project_name: "metro-gb", scene_areas: ["PLATFORM", "LIGHT"], film: { fps: 30, frames: 300 } }),
      "utf-8",
    );
    fs.mkdirSync(path.join(tmpProj, "core"), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, "stills"), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, "core", "camera.json"), '{"data":[]}', "utf-8");
    fs.writeFileSync(path.join(tmpProj, "stills", "greybox_previs.mp4"), "FAKE_MP4_PREVIS", "utf-8");

    // 20a. Even DIRECTOR is blocked from forging board/GREYBOX_APPROVED via write or bash
    const directorRole = DEFAULT_ROSTER.find((r) => r.id === "DIRECTOR");
    assert.equal(checkPathFence(tmpProj, directorRole, "board/GREYBOX_APPROVED").code, "PATH_FENCE_APPROVAL_LOCK");
    assert.equal(checkCommandFence(directorRole, "echo ok > board/GREYBOX_APPROVED").code, "COMMAND_FENCE_APPROVAL_LOCK");

    // 20b. greybox_previs.mp4 is discovered cleanly WITHOUT falsely setting finalVideoReady=true
    const snapBefore = await inspectProject(tmpProj);
    assert.equal(snapBefore.render.greyboxPrevisRel, "stills/greybox_previs.mp4");
    assert.equal(snapBefore.phase.greyboxApproved, false);
    assert.equal(snapBefore.phase.finalVideoReady, false, "Greybox previs MP4 must NOT count as final delivered video");

    // 20c. Dispatching Phase 3 zone builder (PLATFORM) BEFORE board/GREYBOX_APPROVED is hard-blocked
    const rt = new CinemaHarnessRuntime(tmpProj, {
      persist: false,
      watchFiles: false,
      preset: "cinema-22",
      subBotExecutor: async (botId) => ({ ok: true, output: `Ran ${botId}` }),
    });
    const blockedPlatform = await rt.dispatchBot({ botId: "PLATFORM", task: "Build platform", autoRework: false });
    assert.equal(blockedPlatform.ok, false);
    assert.equal(blockedPlatform.code, "GREYBOX_APPROVAL_REQUIRED");

    // LIGHT (Wave 1) is NOT blocked by Phase 2 greybox sign-off
    const lightCheck = checkGreyboxApprovalGate(tmpProj, rt.bots.get("LIGHT").role);
    assert.equal(lightCheck.ok, true);
    rt.dispose();

    // 20d. Human signs board/GREYBOX_APPROVED via POST /api/gate -> unlocks PLATFORM dispatch!
    d = await startHarnessDaemon({
      port: 0,
      projectRoot: tmpProj,
      auth: true,
      singleInstance: false,
      writeHostLock: false,
      persist: false,
      watchFiles: false,
      quiet: true,
    });
    assert.equal(d.status, "started");

    const appRes = await fetch(`${d.baseUrl}/api/gate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${d.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approve_greybox" }),
    });
    assert.equal(appRes.status, 200);
    const appJson = await appRes.json();
    assert.equal(appJson.project.phase.greyboxApproved, true);
    assert.equal(fs.existsSync(path.join(tmpProj, "board", "GREYBOX_APPROVED")), true);

    const platformGateAfter = checkGreyboxApprovalGate(tmpProj, d.runtime.bots.get("PLATFORM").role);
    assert.equal(platformGateAfter.ok, true);
    assert.equal(platformGateAfter.code, "GREYBOX_APPROVED");

    // Revoking removes board/GREYBOX_APPROVED cleanly
    const revRes = await fetch(`${d.baseUrl}/api/gate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${d.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "revoke_greybox" }),
    });
    assert.equal(revRes.status, 200);
    const revJson = await revRes.json();
    assert.equal(revJson.project.phase.greyboxApproved, false);
  } finally {
    if (d && d.status === "started") await d.close();
    if (prevHome === undefined) delete process.env.HC_HOME_DIR;
    else process.env.HC_HOME_DIR = prevHome;
    rmDirSafe(tmpHome);
    rmDirSafe(tmpProj);
  }
});

test("21. Structured sub-bot tools: paged read, list_dir, grep_files, run_blender, and board_mail", () => {
  const tmpProj = makeTempDir("hc-tools-");
  try {
    fs.mkdirSync(path.join(tmpProj, "work", "PLATFORM"), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, "tools"), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, "render"), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, "venv", "Lib"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpProj, "config.json"),
      JSON.stringify({ agents: ["MANAGER", "PLATFORM", "LIGHT"], scene_areas: ["PLATFORM", "LIGHT"] }),
      "utf-8",
    );
    fs.writeFileSync(path.join(tmpProj, "tools", "q.py"), "# queue\n", "utf-8");
    fs.writeFileSync(path.join(tmpProj, "render", "batch.py"), "# batch\n", "utf-8");
    fs.writeFileSync(path.join(tmpProj, "venv", "Lib", "ignored.py"), "NEEDLE_IN_VENV\n", "utf-8");

    const bigLines = Array.from({ length: 300 }, (_, i) => `line_${i + 1}: ${i === 174 ? "TARGET_ANCHOR_XYZ" : "payload"}`);
    fs.writeFileSync(path.join(tmpProj, "work", "PLATFORM", "build.py"), bigLines.join("\n"), "utf-8");

    // 21a. readProjectFilePaged supports exact 1-based startLine/endLine pagination & blocks traversal
    const p1 = readProjectFilePaged(tmpProj, { path: "work/PLATFORM/build.py", startLine: 170, endLine: 180 });
    assert.equal(p1.startLine, 170);
    assert.equal(p1.endLine, 180);
    assert.equal(p1.totalLines, 300);
    assert.equal(p1.text.includes("175: line_175: TARGET_ANCHOR_XYZ"), true);
    assert.equal(p1.readRangeKey, "#L170-180");
    assert.throws(() => readProjectFilePaged(tmpProj, { path: "../outside.txt" }), /escapes PROJECT_ROOT/);

    // Paging 5 distinct line ranges of the SAME file must NEVER falsely trip DUPLICATE_READ_LOOP
    const loopState = { turnToolCallCount: 0, consecutiveReadCounts: new Map() };
    for (let k = 0; k < 5; k++) {
      const g = evaluateTurnLoopGuard(
        loopState,
        "read",
        { path: "work/PLATFORM/build.py", startLine: k * 50 + 1, endLine: (k + 1) * 50 },
        20,
        3,
      );
      assert.equal(g.ok, true, `Distinct line slice #${k + 1} must not trip DUPLICATE_READ_LOOP`);
    }

    // 21b. listProjectDir skips venv/ and filters by extension cleanly
    const listedAll = listProjectDir(tmpProj, { maxDepth: 3 });
    assert.equal(listedAll.entries.some((e) => e.rel.includes("venv/")), false, "list_dir must skip venv/");
    const listedPy = listProjectDir(tmpProj, { maxDepth: 3, ext: ".py" });
    assert.equal(listedPy.entries.some((e) => e.rel === "work/PLATFORM/build.py"), true);
    assert.equal(listedPy.entries.some((e) => e.rel === "config.json"), false);

    // 21c. grepProjectFiles finds exact line & skips venv/
    const grepRes = grepProjectFiles(tmpProj, { pattern: "TARGET_ANCHOR_XYZ" });
    assert.equal(grepRes.matches.length, 1);
    assert.equal(grepRes.matches[0].rel, "work/PLATFORM/build.py");
    assert.equal(grepRes.matches[0].line, 175);
    const grepVenv = grepProjectFiles(tmpProj, { pattern: "NEEDLE_IN_VENV" });
    assert.equal(grepVenv.matches.length, 0, "grep_files must skip venv/");

    // 21d. buildStructuredBlenderInvocation enforces q.py + -b -Y --factory-startup and role fences
    const compactRoster = loadPackRoster("blender-pov", "compact-7");
    const builderA = compactRoster.find((r) => r.id === "BUILDER-A");
    const critic = DEFAULT_ROSTER.find((r) => r.id === "CRITIC");
    const director = DEFAULT_ROSTER.find((r) => r.id === "DIRECTOR");

    const okBuild = buildStructuredBlenderInvocation(tmpProj, builderA, {
      mode: "cpu",
      script: "work/PLATFORM/build.py",
      args: ["--fast"],
    });
    assert.equal(okBuild.ok, true);
    assert.equal(okBuild.argv.includes("-b"), true);
    assert.equal(okBuild.argv.includes("-Y"), true);
    assert.equal(okBuild.argv.includes("--factory-startup"), true);

    const criticBuild = buildStructuredBlenderInvocation(tmpProj, critic, {
      mode: "cpu",
      script: "work/PLATFORM/build.py",
    });
    assert.equal(criticBuild.ok, false);
    assert.equal(criticBuild.code, "COMMAND_FENCE_CRITIC_READONLY");

    const builderBatch = buildStructuredBlenderInvocation(tmpProj, builderA, {
      mode: "gpu",
      script: "render/batch.py",
    });
    assert.equal(builderBatch.ok, false);
    assert.equal(builderBatch.code, "COMMAND_FENCE_DIRECTOR_ONLY");

    // 21e. handleBoardMail delivers & reads atomically with DIRECTOR <-> MANAGER alias & zero "Unknown sender"
    const sent = handleBoardMail(tmpProj, builderA, ["DIRECTOR", "BUILDER-A", "LIGHT"], {
      action: "send",
      to: "MANAGER",
      message: "PLATFORM v1 ready with 0 FAIL.",
    });
    assert.equal(sent.ok, true);
    const read1 = handleBoardMail(tmpProj, director, ["DIRECTOR", "BUILDER-A", "LIGHT"], {
      action: "read",
    });
    assert.equal(read1.ok, true);
    assert.equal(read1.text.includes("PLATFORM v1 ready with 0 FAIL."), true);
    assert.equal(read1.details?.count, 1);

    // Second unread read sees 0 new messages (atomic .txt -> .read transition)
    const read2 = handleBoardMail(tmpProj, director, ["DIRECTOR", "BUILDER-A", "LIGHT"], {
      action: "read",
    });
    assert.equal(read2.details?.count, 0);
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("22. 451 Fallback Vision Model routing: zero-secret SQLite persistence and automatic CRITIC failover", async () => {
  const tmpProj = makeTempDir("hc-fb-vision-");
  const FB_SECRET = "sk-FALLBACK-VISION-SECRET-NEVER-DISK-888";
  try {
    fs.mkdirSync(path.join(tmpProj, "review", "reference"), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, "review", "reference", "ref_street.jpg"), "JPG_REF", "utf-8");

    let primaryCalls = 0;
    let fallbackCalls = 0;
    let fallbackModelSeen = null;

    const rt = new CinemaHarnessRuntime(tmpProj, {
      persist: true,
      watchFiles: false,
      preset: "compact-7",
      subBotExecutor: async () => {
        primaryCalls += 1;
        return { ok: false, output: "", error: "451 The content you provided or machine outputted is blocked." };
      },
      fallbackVisionExecutor: async (_botId, _prompt, fbModel) => {
        fallbackCalls += 1;
        fallbackModelSeen = fbModel;
        fs.writeFileSync(
          path.join(tmpProj, "review", "NOTES.md"),
          "# CRITIC Notes\nInspected review/reference/ref_street.jpg side-by-side.\n",
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmpProj, "review", "SCOREBOARD.md"),
          "# Scoreboard\nVERDICT: APPROVE_FOR_FREEZE\nCompared against review/reference/ref_street.jpg.\n",
          "utf-8",
        );
        return { ok: true, output: "Fallback vision audit completed: APPROVE_FOR_FREEZE" };
      },
    });

    rt.updateFallbackVisionConfig({
      provider: "google",
      modelId: "gemini-2.5-pro",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: FB_SECRET,
    });

    const safeCfg = rt.getSafeConfig();
    assert.ok(safeCfg.fallbackVision);
    assert.equal(safeCfg.fallbackVision.provider, "google");
    assert.equal(safeCfg.fallbackVision.modelId, "gemini-2.5-pro");
    assert.equal(safeCfg.fallbackVision.hasKey, true);

    // Primary CRITIC (stepfun/step-5) hits 451 -> auto-fails over to google/gemini-2.5-pro and passes!
    const dsp = await rt.dispatchBot({ botId: "CRITIC", task: "Audit against real reference photos", autoRework: false });
    assert.equal(dsp.ok, true);
    assert.equal(primaryCalls, 1);
    assert.equal(fallbackCalls, 1);
    assert.equal(fallbackModelSeen.provider, "google");
    assert.equal(fallbackModelSeen.modelId, "gemini-2.5-pro");
    assert.equal(dsp.result.ok, true);
    assert.equal(dsp.result.gateCode, "COMPLETION_GATE_PASSED");

    // Persistence check: fallbackVision endpoint persists in SQLite with ZERO plaintext API key
    rt.persistNow();
    rt.dispose();

    const rawDb = fs.readFileSync(sqliteDbPath(tmpProj)).toString("utf-8");
    assert.equal(rawDb.includes(FB_SECRET), false, "Fallback vision API key must NEVER be written to SQLite");
    assert.equal(rawDb.includes("gemini-2.5-pro"), true, "Fallback vision non-secret endpoint must persist in SQLite");

    const rt2 = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false, preset: "compact-7" });
    assert.equal(rt2.getSafeConfig().fallbackVision?.modelId, "gemini-2.5-pro");
    assert.equal(rt2.getSafeConfig().fallbackVision?.provider, "google");
    rt2.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("23. CRITIC anti-rubber-stamp integrity gate: blocks blind approval, <7.0 contradiction, and omitted areas", () => {
  const tmpProj = makeTempDir("hc-critic-anti-rubber-");
  try {
    const criticRole = DEFAULT_ROSTER.find((r) => r.id === "CRITIC");
    assert.ok(criticRole);
    fs.writeFileSync(
      path.join(tmpProj, "config.json"),
      JSON.stringify({ scene_areas: ["PLATFORM", "STREET", "RAIN", "LIGHT"] }),
      "utf-8",
    );
    fs.mkdirSync(path.join(tmpProj, "review", "reference"), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, "review", "reference", "ref_exit10.jpg"), "REAL_PHOTO", "utf-8");

    const notesPath = path.join(tmpProj, "review", "NOTES.md");
    const scorePath = path.join(tmpProj, "review", "SCOREBOARD.md");

    // 23a. Blind approval admitting real photos were skipped -> COMPLETION_GATE_BLIND_APPROVAL
    fs.writeFileSync(notesPath, "No real-photo files were opened in this audit; reused prior notes as text only.\n", "utf-8");
    fs.writeFileSync(
      scorePath,
      [
        "# SCOREBOARD",
        "VERDICT: APPROVE_FOR_FREEZE",
        "| Area | Geo | Mat | Light | Photo | Mean | Gate |",
        "|---|---|---|---|---|---|---|",
        "| PLATFORM | 8.0 | 7.0 | 7.0 | 7.0 | **7.25** | PASS |",
        "| STREET | 8.0 | 7.0 | 7.0 | 7.0 | **7.25** | PASS |",
        "| RAIN | 7.5 | 7.0 | 7.0 | 7.0 | **7.125** | PASS |",
        "| LIGHT | 8.0 | 7.0 | 7.0 | 7.0 | **7.25** | PASS |",
      ].join("\n"),
      "utf-8",
    );
    const blindRes = checkCompletionGate(tmpProj, criticRole);
    assert.equal(blindRes.ok, false);
    assert.equal(blindRes.code, "COMPLETION_GATE_BLIND_APPROVAL");

    // 23b. Score contradiction (RAIN mean = 6.5 < 7.0 alongside APPROVE_FOR_FREEZE) -> COMPLETION_GATE_SCORE_CONTRADICTION
    fs.writeFileSync(notesPath, "Opened review/reference/ref_exit10.jpg side-by-side.\n", "utf-8");
    const contraScore = [
      "# SCOREBOARD",
      "VERDICT: APPROVE_FOR_FREEZE",
      "Compared against review/reference/ref_exit10.jpg.",
      "| Area | Geo | Mat | Light | Photo | Mean | Gate |",
      "|---|---|---|---|---|---|---|",
      "| PLATFORM | 8.0 | 7.5 | 7.5 | 7.0 | **7.5** | PASS |",
      "| STREET | 8.0 | 7.5 | 7.0 | 7.0 | **7.375** | PASS |",
      "| RAIN | 6.5 | 6.5 | 6.5 | 6.5 | **6.5** | FAIL |",
      "| LIGHT | 8.0 | 7.5 | 7.5 | 7.0 | **7.5** | PASS |",
    ].join("\n");
    fs.writeFileSync(scorePath, contraScore, "utf-8");
    const contraRes = checkCompletionGate(tmpProj, criticRole);
    assert.equal(contraRes.ok, false);
    assert.equal(contraRes.code, "COMPLETION_GATE_SCORE_CONTRADICTION");

    // 23c. Omitted area (RAIN missing from SCOREBOARD) -> COMPLETION_GATE_OMITTED_AREAS
    const omittedScore = [
      "# SCOREBOARD",
      "VERDICT: APPROVE_FOR_FREEZE",
      "Compared against review/reference/ref_exit10.jpg.",
      "| Area | Geo | Mat | Light | Photo | Mean | Gate |",
      "|---|---|---|---|---|---|---|",
      "| PLATFORM | 8.0 | 7.5 | 7.5 | 7.0 | **7.5** | PASS |",
      "| STREET | 8.0 | 7.5 | 7.0 | 7.0 | **7.375** | PASS |",
      "| LIGHT | 8.0 | 7.5 | 7.5 | 7.0 | **7.5** | PASS |",
    ].join("\n");
    fs.writeFileSync(scorePath, omittedScore, "utf-8");
    const omittedRes = checkCompletionGate(tmpProj, criticRole);
    assert.equal(omittedRes.ok, false);
    assert.equal(omittedRes.code, "COMPLETION_GATE_OMITTED_AREAS");

    // 23d. Honest BLOCK_FREEZE with <7.0 area passes CRITIC gate (valid blocking audit)
    fs.writeFileSync(scorePath, contraScore.replace("APPROVE_FOR_FREEZE", "BLOCK_FREEZE"), "utf-8");
    const blockOk = checkCompletionGate(tmpProj, criticRole);
    assert.equal(blockOk.ok, true);
    assert.equal(blockOk.details?.verdict, "BLOCK_FREEZE");

    // 23e. Complete APPROVE_FOR_FREEZE with real-photo compare & all areas >= 7.0 passes cleanly
    const cleanScore = contraScore.replace("| RAIN | 6.5 | 6.5 | 6.5 | 6.5 | **6.5** | FAIL |", "| RAIN | 7.5 | 7.5 | 7.5 | 7.5 | **7.5** | PASS |");
    fs.writeFileSync(scorePath, cleanScore, "utf-8");
    const passRes = auditCriticApprovalIntegrity(tmpProj, cleanScore, fs.readFileSync(notesPath, "utf-8"));
    assert.equal(passRes.ok, true);
    assert.equal(checkCompletionGate(tmpProj, criticRole).ok, true);
  } finally {
    rmDirSafe(tmpProj);
  }
});

test("24. Template throughput & delivery upgrades: batch chunk=50, dual-profile encode.py, and story-aware fetch_scene_assets.py", () => {
  const tplRoot = path.resolve("..", "..", "resources", "packs", "blender-pov", "template");
  const batchPy = fs.readFileSync(path.join(tplRoot, "render", "batch.py"), "utf-8");
  const encodePy = fs.readFileSync(path.join(tplRoot, "post", "encode.py"), "utf-8");
  const fetchPy = fs.readFileSync(path.join(tplRoot, "tools", "fetch_scene_assets.py"), "utf-8");

  assert.equal(
    batchPy.includes('_opt(av, "chunk", 50)') || batchPy.includes("default_chunk = 50"),
    true,
    "batch.py default chunk should be 50 for persistent_data throughput",
  );
  assert.equal(encodePy.includes("--web-copy"), true, "encode.py must support --web-copy dual delivery");
  assert.equal(encodePy.includes('maxrate="12M"'), true, "encode.py web profile must cap high-frequency bitrate at 12M");
  assert.equal(fetchPy.includes("_infer_preset"), true, "fetch_scene_assets.py must support story-aware preset inference");
  assert.equal(fetchPy.includes('elif preset == "urban":'), true, "fetch_scene_assets.py must include urban 3D COTS model preset");
});

test("25. Fresh template project starts at 0% (no false 100% W0 completion) and lights up only active waves", async () => {
  const parentDir = makeTempDir("hc-w0-honest-");
  const projDir = path.join(parentDir, "fresh-film");
  try {
    const initRes = initProjectFromTemplate(projDir, { frames: 300, fps: 30 });
    assert.equal(initRes.ok, true);

    const rt = new CinemaHarnessRuntime(projDir, { persist: false, watchFiles: false, preset: "cinema-22" });
    const snap = await inspectProject(projDir);
    const wf0 = rt.getWorkflowGraph(snap);

    assert.equal(wf0.waves[0].progressPct, 0, "Fresh template project MUST NOT start with 100% W0 Screenplay");
    assert.equal(wf0.waves[0].status, "pending");
    assert.equal(wf0.waves[1].progressPct, 0, "Fresh template project MUST NOT falsely pass W1 from boilerplate CONTRACT.md");
    assert.equal(wf0.waves[1].status, "pending");
    assert.equal(wf0.summary.overallProgressPct, 0);
    assert.deepEqual(wf0.summary.activeWaves, []);

    // When WRITER starts working, ONLY W0 lights up in activeWaves
    const writer = rt.bots.get("WRITER");
    assert.ok(writer);
    writer.status = "working";
    writer.workingStartedAt = Date.now();
    const wfWriting = rt.getWorkflowGraph(snap);
    assert.deepEqual(wfWriting.summary.activeWaves, [0]);
    assert.equal(wfWriting.waves[0].status, "active");
    assert.equal(wfWriting.waves[0].progressPct, 50);
    assert.equal(wfWriting.waves[1].status, "pending");

    // Once WRITER writes script/SCREENPLAY.md and finishes, W0 reaches 100% while W1 stays 0%
    writer.status = "idle";
    writer.workingStartedAt = null;
    fs.mkdirSync(path.join(projDir, "script"), { recursive: true });
    fs.writeFileSync(path.join(projDir, "script", "SCREENPLAY.md"), "# Rainy Rooftop\nBeat 1...\n", "utf-8");
    const wfDoneW0 = rt.getWorkflowGraph(snap);
    assert.equal(wfDoneW0.waves[0].progressPct, 100);
    assert.equal(wfDoneW0.waves[0].status, "done");
    assert.equal(wfDoneW0.waves[1].progressPct, 0, "W1 must stay 0% until Director actually breaks down the screenplay");
    assert.deepEqual(wfDoneW0.summary.activeWaves, []);

    rt.dispose();
  } finally {
    rmDirSafe(parentDir);
  }
});
