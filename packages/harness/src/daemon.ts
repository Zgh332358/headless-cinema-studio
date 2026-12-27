import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  detectExistingHost,
  EXIT_CODE_EXISTING_HOST,
  findAvailablePort,
  generateHostToken,
  HARNESS_VERSION,
  isAllowedCorsOrigin,
  readUserPrefs,
  removeHostRecordIfOwned,
  resolveDefaultProjectRoot,
  saveLastProjectRoot,
  writeHostRecord,
} from "./host.js";
import { PIPELINE_TASK_CATALOG } from "./pipeline.js";
import { initProjectFromTemplate, inspectProject, setupProjectVenv } from "./project-state.js";
import { CinemaHarnessRuntime } from "./runtime.js";
import type { AddBuilderBotInput, HostRecord, PipelineRunRequest } from "./types.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

export interface DaemonOptions {
  port?: number;
  host?: string;
  projectRoot?: string;
  webDir?: string;
  auth?: boolean;
  token?: string;
  writeHostLock?: boolean;
  singleInstance?: boolean;
  persist?: boolean;
  watchFiles?: boolean;
  quiet?: boolean;
}

export interface RunningDaemon {
  status: "started";
  host: string;
  port: number;
  baseUrl: string;
  token: string;
  authRequired: boolean;
  record: HostRecord;
  server: http.Server;
  runtime: CinemaHarnessRuntime;
  close: () => Promise<void>;
}

export interface ExistingDaemonResult {
  status: "existing";
  exitCode: number;
  record: HostRecord;
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body, "utf-8"),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  } catch {
    return {};
  }
}

function streamFileWithRange(req: http.IncomingMessage, res: http.ServerResponse, filePath: string): void {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || "application/octet-stream";
  const range = req.headers.range;

  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Type": contentType,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Content-Type": contentType,
    "Cache-Control": ext === ".html" || ext === ".js" || ext === ".css" ? "no-store" : "public, max-age=30",
  });
  fs.createReadStream(filePath).pipe(res);
}

function resolveDefaultWebDir(): string {
  const pkgRoot = path.resolve(import.meta.dirname, "..");
  const candidates = [
    path.resolve(pkgRoot, "..", "..", "web"),
    path.resolve(process.cwd(), "web"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) return dir;
  }
  return candidates[0];
}

function extractRequestToken(req: http.IncomingMessage, url: URL, allowQueryToken: boolean): string {
  const authHeader = String(req.headers.authorization || "");
  if (authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  if (allowQueryToken) {
    const q = url.searchParams.get("token");
    if (q) return q.trim();
  }
  return "";
}

/**
 * Start the standalone `hc-host` loopback HTTP + SSE daemon.
 * Enforces single-instance lock (`~/.headless-cinema/host.json`), strict loopback CORS,
 * and Bearer Token authentication on all `/api/*` endpoints (except `/api/health`).
 */
export async function startHarnessDaemon(
  options: DaemonOptions = {},
): Promise<RunningDaemon | ExistingDaemonResult> {
  const host = options.host || "127.0.0.1";
  const singleInstance = options.singleInstance !== false;
  const writeHostLock = options.writeHostLock !== false;
  const authRequired = options.auth !== false;
  const preferredPort = options.port ?? Number(process.env.HC_PORT || process.env.PORT || 3777);

  if (singleInstance) {
    const existing = await detectExistingHost(HARNESS_VERSION);
    if (existing.status === "running") {
      return {
        status: "existing",
        exitCode: EXIT_CODE_EXISTING_HOST,
        record: existing.record,
      };
    }
  }

  const port = await findAvailablePort(preferredPort, host);
  const token = options.token || generateHostToken();
  const startedAt = Date.now();
  const initialProjectRoot =
    options.projectRoot !== undefined ? options.projectRoot : resolveDefaultProjectRoot();
  const webDir = options.webDir ? path.resolve(options.webDir) : resolveDefaultWebDir();

  const runtime = new CinemaHarnessRuntime(initialProjectRoot, {
    persist: options.persist !== false,
    watchFiles: options.watchFiles !== false,
    syncGlobalPrefs: options.persist !== false,
  });

  const sseClients = new Set<http.ServerResponse>();
  let closed = false;
  let closeFn!: () => Promise<void>;

  const server = http.createServer(async (req, res) => {
    try {
      const origin = req.headers.origin;
      if (origin) {
        if (!isAllowedCorsOrigin(origin)) {
          sendJson(res, 403, { ok: false, error: `CORS origin blocked: ${origin}` });
          return;
        }
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        res.setHeader("Vary", "Origin");
      }

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url || "/", `http://${req.headers.host || `${host}:${port}`}`);
      const p = url.pathname;

      // 0. Public health probe & A2A Well-Known Agent Card discovery (no auth required)
      if (p === "/api/health" && req.method === "GET") {
        sendJson(res, 200, {
          ok: true,
          version: HARNESS_VERSION,
          pid: process.pid,
          host,
          port,
          projectRoot: runtime.projectRoot,
          startedAt,
          authRequired,
        });
        return;
      }

      if (p === "/.well-known/agent.json" && req.method === "GET") {
        sendJson(res, 200, runtime.getOrchestratorCard(`http://${host}:${port}`));
        return;
      }

      // 0.5 Local same-origin / localhost dev bootstrap (blocks cross-site pages)
      if (p === "/api/bootstrap" && req.method === "GET") {
        const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
        if (fetchSite === "cross-site" || (origin && !isAllowedCorsOrigin(origin))) {
          sendJson(res, 403, { ok: false, error: "Bootstrap forbidden for cross-site origin" });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          baseUrl: `http://${host}:${port}`,
          token: authRequired ? token : "",
          version: HARNESS_VERSION,
          authRequired,
        });
        return;
      }

      // Strict Bearer Token guard for all other /api/* endpoints
      if (p.startsWith("/api/")) {
        if (authRequired) {
          const allowQuery = p === "/api/events" || p === "/api/file";
          const supplied = extractRequestToken(req, url, allowQuery);
          if (!constantTimeTokenMatch(supplied, token)) {
            sendJson(res, 401, {
              ok: false,
              error: "Unauthorized: missing or invalid Bearer token",
            });
            return;
          }
        }
      }

      // 1. Live SSE stream
      if (p === "/api/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        sseClients.add(res);
        res.write(`event: hello\ndata: ${JSON.stringify({ ts: Date.now(), version: HARNESS_VERSION })}\n\n`);
        const unsub = runtime.subscribe(({ type, data }) => {
          try {
            res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
          } catch {
            // drop dead stream
          }
        });
        const ping = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            clearInterval(ping);
          }
        }, 20000);
        req.on("close", () => {
          clearInterval(ping);
          unsub();
          sseClients.delete(res);
        });
        return;
      }

      // 2. Full studio snapshot (includes live Film + A2A Workflow Graph)
      if (p === "/api/state" && req.method === "GET") {
        const project = await inspectProject(runtime.projectRoot);
        sendJson(res, 200, {
          project,
          roster: runtime.getRosterSummary(),
          workflow: runtime.getWorkflowGraph(project),
          config: runtime.getSafeConfig(),
          catalog: runtime.getModelCatalog(),
          pipeline: {
            jobs: runtime.pipeline.listJobs(),
            catalog: PIPELINE_TASK_CATALOG,
          },
          host: {
            pid: process.pid,
            port,
            host,
            version: HARNESS_VERSION,
            startedAt,
            authRequired,
          },
          prefs: readUserPrefs(),
        });
        return;
      }

      // 2.5 A2A Agent Cards & Live Collaboration Workflow Graph endpoints
      if (p === "/api/a2a/cards" && req.method === "GET") {
        sendJson(res, 200, {
          ok: true,
          orchestrator: runtime.getOrchestratorCard(`http://${host}:${port}`),
          cards: runtime.getA2AAgentCards(`http://${host}:${port}`),
        });
        return;
      }
      if (p === "/api/workflow" && req.method === "GET") {
        const project = await inspectProject(runtime.projectRoot);
        sendJson(res, 200, {
          ok: true,
          workflow: runtime.getWorkflowGraph(project),
        });
        return;
      }
      if (p === "/api/roster/preset" && req.method === "POST") {
        const body = await readBody(req);
        const preset = body.preset === "compact-7" ? "compact-7" : "cinema-22";
        const switched = runtime.switchPreset(preset);
        const project = await inspectProject(runtime.projectRoot);
        sendJson(res, 200, {
          ...switched,
          roster: runtime.getRosterSummary(),
          workflow: runtime.getWorkflowGraph(project),
        });
        return;
      }
      if (p === "/api/roster/sync-areas" && req.method === "POST") {
        const body = await readBody(req);
        const areas = Array.isArray(body.areas)
          ? body.areas.map((a: any) => String(a).trim()).filter(Boolean)
          : undefined;
        const mode = body.mode === "compact" || body.mode === "per-area" ? body.mode : undefined;
        const synced = runtime.syncRosterToProjectAreas({ areas, mode });
        const project = await inspectProject(runtime.projectRoot);
        sendJson(res, synced.ok ? 200 : 400, {
          ...synced,
          roster: runtime.getRosterSummary(),
          workflow: runtime.getWorkflowGraph(project),
        });
        return;
      }

      // 3. Switch project root
      if (p === "/api/project" && req.method === "POST") {
        const body = await readBody(req);
        const nextRoot = String(body.projectRoot || "").trim();
        if (!nextRoot || !fs.existsSync(nextRoot)) {
          sendJson(res, 400, { ok: false, error: `项目目录不存在：${nextRoot}` });
          return;
        }
        runtime.setProjectRoot(nextRoot);
        saveLastProjectRoot(runtime.projectRoot);
        if (writeHostLock) {
          writeHostRecord({ pid: process.pid, port, host, token, version: HARNESS_VERSION, startedAt, projectRoot: runtime.projectRoot });
        }
        const project = await inspectProject(runtime.projectRoot);
        sendJson(res, 200, { ok: true, project, roster: runtime.getRosterSummary() });
        return;
      }

      // 3.5 Initialize a new project from self-contained template (+ optional uv/venv)
      if (p === "/api/project/init" && req.method === "POST") {
        const body = await readBody(req);
        const targetDir = String(body.targetDir || "").trim();
        if (!targetDir) {
          sendJson(res, 400, { ok: false, error: "请指定新项目目录路径" });
          return;
        }
        const frames = body.frames ? Number(body.frames) : undefined;
        const fps = body.fps ? Number(body.fps) : undefined;
        const sceneAreas = Array.isArray(body.sceneAreas)
          ? body.sceneAreas.map((s: any) => String(s).trim()).filter(Boolean)
          : undefined;
        const initRes = initProjectFromTemplate(targetDir, { frames, fps, sceneAreas });
        if (!initRes.ok) {
          sendJson(res, 400, initRes);
          return;
        }

        let venvResult: { ok: boolean; method: string; output: string } | undefined;
        if (body.initVenv) {
          venvResult = await setupProjectVenv(initRes.projectRoot);
        }

        runtime.setProjectRoot(initRes.projectRoot);
        saveLastProjectRoot(runtime.projectRoot);
        if (writeHostLock) {
          writeHostRecord({ pid: process.pid, port, host, token, version: HARNESS_VERSION, startedAt, projectRoot: runtime.projectRoot });
        }
        const project = await inspectProject(runtime.projectRoot);
        sendJson(res, 200, {
          ok: true,
          copiedFiles: initRes.copiedFiles,
          venv: venvResult,
          project,
          roster: runtime.getRosterSummary(),
        });
        return;
      }

      // 3.6 One-click venv setup (uv preferred)
      if (p === "/api/project/setup-venv" && req.method === "POST") {
        if (!runtime.projectRoot) {
          sendJson(res, 400, { ok: false, error: "请先选择或创建项目目录" });
          return;
        }
        const result = await setupProjectVenv(runtime.projectRoot);
        sendJson(res, result.ok ? 200 : 500, result);
        return;
      }

      // 4. Add / Remove Custom Builder Bots
      if (p === "/api/bots" && req.method === "POST") {
        const body = (await readBody(req)) as AddBuilderBotInput;
        const out = runtime.addBuilderBot(body);
        sendJson(res, out.ok ? 200 : 400, { ...out, roster: runtime.getRosterSummary() });
        return;
      }
      const deleteBotMatch = p.match(/^\/api\/bots\/([^/]+)$/);
      if (deleteBotMatch && req.method === "DELETE") {
        const botId = decodeURIComponent(deleteBotMatch[1]);
        const out = runtime.removeBot(botId);
        sendJson(res, out.ok ? 200 : 400, { ...out, roster: runtime.getRosterSummary() });
        return;
      }

      // 5. Bot console events
      if (p.startsWith("/api/bots/") && p.endsWith("/events") && req.method === "GET") {
        const botId = decodeURIComponent(p.split("/")[3] || "");
        const branchId = url.searchParams.get("branchId") || undefined;
        sendJson(res, 200, { botId, events: runtime.getBotEvents(botId, branchId) });
        return;
      }

      // 6. Send prompt (with optional multimodal images) / Abort / Fork / Switch branch
      if (p.startsWith("/api/bots/") && p.endsWith("/prompt") && req.method === "POST") {
        const botId = decodeURIComponent(p.split("/")[3] || "");
        const body = await readBody(req);
        const text = String(body.text || "").trim();
        const images = Array.isArray(body.images) ? body.images : undefined;
        if (!text && (!images || images.length === 0)) {
          sendJson(res, 400, { ok: false, error: "Empty prompt" });
          return;
        }
        const out = await runtime.sendPrompt(botId, text, images);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (p.startsWith("/api/bots/") && p.endsWith("/abort") && req.method === "POST") {
        const botId = decodeURIComponent(p.split("/")[3] || "");
        sendJson(res, 200, { ok: runtime.abortBot(botId) });
        return;
      }
      if (p.startsWith("/api/bots/") && p.endsWith("/fork") && req.method === "POST") {
        const botId = decodeURIComponent(p.split("/")[3] || "");
        const body = await readBody(req);
        const branch = runtime.forkBranch(botId, body.label);
        sendJson(res, branch ? 200 : 404, { ok: Boolean(branch), branch });
        return;
      }
      if (p.startsWith("/api/bots/") && p.endsWith("/branch") && req.method === "POST") {
        const botId = decodeURIComponent(p.split("/")[3] || "");
        const body = await readBody(req);
        const ok = runtime.switchBranch(botId, String(body.branchId || "main"));
        sendJson(res, ok ? 200 : 404, { ok });
        return;
      }

      // 7. Interactive Guardrail Hook test (zero LLM cost)
      if (p.startsWith("/api/bots/") && p.endsWith("/test-guardrail") && req.method === "POST") {
        const botId = decodeURIComponent(p.split("/")[3] || "");
        const body = await readBody(req);
        const testType = body.testType as "path_violation" | "bare_blender" | "completion_gate";
        const result = runtime.testGuardrail(botId, testType);
        sendJson(res, 200, { ok: true, result });
        return;
      }

      // 8. Per-bot config & reset
      if (p.startsWith("/api/bots/") && p.endsWith("/config/reset") && req.method === "POST") {
        const botId = decodeURIComponent(p.split("/")[3] || "");
        const out = runtime.resetBotConfig(botId);
        sendJson(res, out.ok ? 200 : 404, {
          ...out,
          roster: runtime.getRosterSummary(),
          config: runtime.getSafeConfig(),
          catalog: runtime.getModelCatalog(),
        });
        return;
      }
      if (p.startsWith("/api/bots/") && p.endsWith("/config") && req.method === "POST") {
        const botId = decodeURIComponent(p.split("/")[3] || "");
        const body = await readBody(req);
        const out = runtime.updateBotConfig(botId, body);
        sendJson(res, out.ok ? 200 : 400, {
          ...out,
          roster: runtime.getRosterSummary(),
          config: runtime.getSafeConfig(),
          catalog: runtime.getModelCatalog(),
        });
        return;
      }

      // 8.5 Dispatches inspection
      if (p === "/api/dispatches" && req.method === "GET") {
        sendJson(res, 200, { ok: true, dispatches: runtime.listDispatches(50) });
        return;
      }
      const dispatchMatch = p.match(/^\/api\/dispatches\/([^/]+)$/);
      if (dispatchMatch && req.method === "GET") {
        const rec = runtime.getDispatchRecord(decodeURIComponent(dispatchMatch[1]));
        sendJson(res, rec ? 200 : 404, rec ? { ok: true, dispatch: rec } : { ok: false, error: "Not found" });
        return;
      }

      // 9. Human-in-the-Loop Gate controls (board/GREYBOX_APPROVED, render/APPROVED, render/STOP)
      if (p === "/api/gate" && req.method === "POST") {
        if (!runtime.projectRoot) {
          sendJson(res, 400, { ok: false, error: "未选择项目目录" });
          return;
        }
        const body = await readBody(req);
        const action = String(body.action || "");
        const renderDir = path.join(runtime.projectRoot, "render");
        const boardDir = path.join(runtime.projectRoot, "board");
        fs.mkdirSync(renderDir, { recursive: true });
        fs.mkdirSync(boardDir, { recursive: true });
        if (action === "approve_greybox") {
          fs.writeFileSync(
            path.join(boardDir, "GREYBOX_APPROVED"),
            `Greybox approved via Headless Cinema Studio at ${new Date().toISOString()}\n`,
            "utf-8",
          );
        } else if (action === "revoke_greybox") {
          const f = path.join(boardDir, "GREYBOX_APPROVED");
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } else if (action === "approve_render") {
          fs.writeFileSync(
            path.join(renderDir, "APPROVED"),
            `Approved via Headless Cinema Studio at ${new Date().toISOString()}\n`,
            "utf-8",
          );
          const stopFile = path.join(renderDir, "STOP");
          if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile);
        } else if (action === "revoke_render") {
          const f = path.join(renderDir, "APPROVED");
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } else if (action === "stop_render") {
          fs.writeFileSync(path.join(renderDir, "STOP"), `Stop requested at ${new Date().toISOString()}\n`, "utf-8");
        } else if (action === "clear_stop") {
          const f = path.join(renderDir, "STOP");
          if (fs.existsSync(f)) fs.unlinkSync(f);
        }
        const project = await inspectProject(runtime.projectRoot);
        runtime.emit("state_dirty", { action });
        sendJson(res, 200, { ok: true, project, workflow: runtime.getWorkflowGraph(project) });
        return;
      }

      // 10. Pipeline Runner API + Legacy /api/run-check compatibility
      if (p === "/api/pipeline/jobs" && req.method === "GET") {
        sendJson(res, 200, {
          ok: true,
          jobs: runtime.pipeline.listJobs(),
          catalog: PIPELINE_TASK_CATALOG,
        });
        return;
      }
      if (p === "/api/pipeline/run" && req.method === "POST") {
        const body = (await readBody(req)) as PipelineRunRequest;
        const started = runtime.pipeline.startJob(body);
        if (!started.ok) {
          sendJson(res, 400, started);
          return;
        }
        sendJson(res, 200, { ok: true, job: started.job });
        return;
      }
      const killJobMatch = p.match(/^\/api\/pipeline\/jobs\/([^/]+)\/kill$/);
      if (killJobMatch && req.method === "POST") {
        const jobId = decodeURIComponent(killJobMatch[1]);
        const ok = runtime.pipeline.killJob(jobId);
        sendJson(res, ok ? 200 : 404, { ok });
        return;
      }
      if (p === "/api/run-check" && req.method === "POST") {
        const body = await readBody(req);
        const area = String(body.area || "").replace(/[^A-Za-z0-9_]/g, "");
        if (!area) {
          sendJson(res, 400, { ok: false, error: "Invalid area name" });
          return;
        }
        const started = runtime.pipeline.startJob({ taskId: "check_area", area });
        if (!started.ok) {
          sendJson(res, 400, started);
          return;
        }
        const done = await started.wait;
        sendJson(res, 200, {
          ok: done.status === "done",
          output: done.logLines.join("\n").slice(-6000),
          job: done,
        });
        return;
      }

      // 11. Model catalog, providers, discovery, live test & initial default tiers
      if (p === "/api/models/catalog" && req.method === "GET") {
        sendJson(res, 200, { ok: true, ...runtime.getModelCatalog() });
        return;
      }
      if (p === "/api/models/discover" && req.method === "POST") {
        const body = await readBody(req);
        const result = await runtime.discoverModels({
          provider: String(body.provider || ""),
          baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
          api: body.api === "anthropic-messages" || body.api === "openai-completions" ? body.api : undefined,
          apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
        });
        sendJson(res, 200, result);
        return;
      }
      if (p === "/api/models/test" && req.method === "POST") {
        const body = await readBody(req);
        const result = await runtime.testModelConnection({
          botId: typeof body.botId === "string" ? body.botId : undefined,
          provider: String(body.provider || ""),
          modelId: String(body.modelId || ""),
          baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
          mode: body.mode === "custom" ? "custom" : "builtin",
          api: body.api === "anthropic-messages" || body.api === "openai-completions" ? body.api : undefined,
          apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
        });
        sendJson(res, 200, result);
        return;
      }
      if (p === "/api/models/test-concurrency" && req.method === "POST") {
        const body = await readBody(req);
        const result = await runtime.testModelConcurrency({
          botId: typeof body.botId === "string" ? body.botId : undefined,
          provider: String(body.provider || ""),
          modelId: String(body.modelId || ""),
          baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
          mode: body.mode === "custom" ? "custom" : "builtin",
          api: body.api === "anthropic-messages" || body.api === "openai-completions" ? body.api : undefined,
          apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
          maxProbe: typeof body.maxProbe === "number" ? body.maxProbe : undefined,
          levels: Array.isArray(body.levels) ? body.levels : undefined,
          stopOnRateLimit: body.stopOnRateLimit !== false,
          autoApply: Boolean(body.autoApply),
        });
        sendJson(res, 200, {
          ...result,
          config: runtime.getSafeConfig(),
          catalog: runtime.getModelCatalog(),
        });
        return;
      }
      if (p === "/api/concurrency" && req.method === "GET") {
        sendJson(res, 200, { ok: true, concurrency: runtime.getConcurrencySnapshot() });
        return;
      }
      if (p === "/api/concurrency" && req.method === "POST") {
        const body = await readBody(req);
        const out = runtime.updateConcurrencyConfig({
          maxConcurrentDispatches:
            typeof body.maxConcurrentDispatches === "number"
              ? body.maxConcurrentDispatches
              : undefined,
          providerLimits:
            body.providerLimits && typeof body.providerLimits === "object"
              ? body.providerLimits
              : undefined,
        });
        const project = runtime.projectRoot ? await inspectProject(runtime.projectRoot) : null;
        sendJson(res, 200, {
          ...out,
          config: runtime.getSafeConfig(),
          catalog: runtime.getModelCatalog(),
          workflow: runtime.getWorkflowGraph(project),
        });
        return;
      }
      if (p === "/api/providers" && req.method === "POST") {
        const body = await readBody(req);
        const out = runtime.upsertProviderProfile(body as any);
        sendJson(res, out.ok ? 200 : 400, {
          ...out,
          config: runtime.getSafeConfig(),
          roster: runtime.getRosterSummary(),
          catalog: runtime.getModelCatalog(),
        });
        return;
      }
      const deleteProviderMatch = p.match(/^\/api\/providers\/([^/]+)$/);
      if (deleteProviderMatch && req.method === "DELETE") {
        const providerId = decodeURIComponent(deleteProviderMatch[1]);
        const out = runtime.deleteProviderProfile(providerId);
        sendJson(res, out.ok ? 200 : 400, {
          ...out,
          config: runtime.getSafeConfig(),
          roster: runtime.getRosterSummary(),
          catalog: runtime.getModelCatalog(),
        });
        return;
      }
      if (p === "/api/keys/hydrate" && req.method === "POST") {
        const body = await readBody(req);
        const resHydrate = runtime.hydrateMemoryKeys({
          providers: body.providers,
          bots: body.bots,
        });
        sendJson(res, 200, {
          ok: true,
          ...resHydrate,
          config: runtime.getSafeConfig(),
          roster: runtime.getRosterSummary(),
          catalog: runtime.getModelCatalog(),
        });
        return;
      }
      if (p === "/api/config/apply-defaults" && req.method === "POST") {
        const body = await readBody(req);
        const tier = body.tier === "high" || body.tier === "fast" ? body.tier : undefined;
        runtime.applyDefaultsToAllBots(tier);
        sendJson(res, 200, {
          ok: true,
          config: runtime.getSafeConfig(),
          roster: runtime.getRosterSummary(),
          catalog: runtime.getModelCatalog(),
        });
        return;
      }
      if (p === "/api/config" && req.method === "POST") {
        const body = await readBody(req);
        const applyToBots = Boolean(body.applyToBots);
        if (body.high) runtime.updateModelConfig("high", body.high, { applyToBots });
        if (body.fast) runtime.updateModelConfig("fast", body.fast, { applyToBots });
        if (body.fallbackVision !== undefined) {
          runtime.updateFallbackVisionConfig(body.fallbackVision);
        }
        sendJson(res, 200, {
          ok: true,
          config: runtime.getSafeConfig(),
          roster: runtime.getRosterSummary(),
          catalog: runtime.getModelCatalog(),
        });
        return;
      }

      // 11.5 Graceful shutdown endpoint (for Desktop tray "完全退出")
      if (p === "/api/shutdown" && req.method === "POST") {
        sendJson(res, 200, { ok: true, message: "Shutting down hc-host..." });
        setTimeout(() => {
          closeFn().then(() => process.exit(0));
        }, 120);
        return;
      }

      // 12. Safe project file streamer (images, WAV, MP4 with HTTP Range seeking)
      if (p === "/api/file" && req.method === "GET") {
        if (!runtime.projectRoot) {
          res.writeHead(404);
          res.end("No active project");
          return;
        }
        const rel = url.searchParams.get("path") || "";
        const rootAbs = path.resolve(runtime.projectRoot);
        const targetAbs = path.resolve(rootAbs, rel);
        const checkRel = path.relative(rootAbs, targetAbs);
        if (checkRel.startsWith("..") || path.isAbsolute(checkRel)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }
        streamFileWithRange(req, res, targetAbs);
        return;
      }

      // 13. Static frontend assets
      if (p.startsWith("/api/")) {
        sendJson(res, 404, { ok: false, error: `Unknown API route: ${req.method} ${p}` });
        return;
      }
      const staticRel = p === "/" ? "index.html" : p.replace(/^\/+/, "");
      const staticAbs = path.resolve(webDir, staticRel);
      if (!staticAbs.startsWith(webDir)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      streamFileWithRange(req, res, staticAbs);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const record: HostRecord = {
    pid: process.pid,
    port,
    host,
    token,
    version: HARNESS_VERSION,
    startedAt,
    projectRoot: runtime.projectRoot,
  };

  if (writeHostLock) {
    writeHostRecord(record);
  }

  closeFn = async () => {
    if (closed) return;
    closed = true;
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    runtime.dispose();
    if (writeHostLock) {
      removeHostRecordIfOwned(process.pid);
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  const baseUrl = `http://${host}:${port}`;
  if (!options.quiet) {
    console.log(`\n  Headless Cinema Host (hc-host v${HARNESS_VERSION})`);
    console.log(`  URL:     ${baseUrl}`);
    console.log(`  Auth:    ${authRequired ? "Bearer Token enabled (written to host.json)" : "disabled (--no-auth)"}`);
    console.log(`  Project: ${runtime.projectRoot || "(empty — select or create a project in UI)"}\n`);
  }

  return {
    status: "started",
    host,
    port,
    baseUrl,
    token,
    authRequired,
    record,
    server,
    runtime,
    close: closeFn,
  };
}
