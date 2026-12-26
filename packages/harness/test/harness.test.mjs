import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  checkCommandFence,
  checkCompletionGate,
  checkPathFence,
  CinemaHarnessRuntime,
  compactMessagesForLlm,
  DEFAULT_ROSTER,
  DISPATCH_SUMMARY_MAX_CHARS,
  EXIT_CODE_EXISTING_HOST,
  getHostFilePath,
  getLastRunLogPath,
  initProjectFromTemplate,
  inspectPiTurnOutcome,
  isContentFilterError,
  loadPackRoster,
  MAX_DISPATCHES_PER_REQUEST,
  runWatchdog,
  savePersistedState,
  sqliteDbPath,
  startHarnessDaemon,
} from "../dist/index.js";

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
