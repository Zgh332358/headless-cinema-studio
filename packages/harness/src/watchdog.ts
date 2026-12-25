import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODE_EXISTING_HOST, getHomeStateDir, getLastRunLogPath, HARNESS_VERSION } from "./host.js";

const BACKOFF_MS = [1000, 2000, 5000, 15000];
const COLD_START_WINDOW_MS = 10_000;
const MAX_CONSECUTIVE_COLD_FAILURES = 3;
const MAX_LOG_RING = 200;

export interface WatchdogOptions {
  port?: number;
  projectRoot?: string;
  webDir?: string;
  noAuth?: boolean;
  /** Override child command for testing */
  spawnTarget?: { exe: string; args: string[] };
  /** Override backoff schedule for testing */
  backoffMs?: number[];
  /** Override cold-start threshold for testing */
  coldStartWindowMs?: number;
}

function buildDefaultSpawnTarget(options: WatchdogOptions): { exe: string; args: string[] } {
  const isTs = import.meta.filename.endsWith(".ts");
  const cliFile = path.join(import.meta.dirname, isTs ? "cli.ts" : "cli.js");
  const daemonArgs = ["daemon"];
  if (options.port !== undefined) daemonArgs.push("--port", String(options.port));
  if (options.projectRoot) daemonArgs.push("--dir", options.projectRoot);
  if (options.webDir) daemonArgs.push("--web-dir", options.webDir);
  if (options.noAuth) daemonArgs.push("--no-auth");

  const execArgs = isTs ? [...process.execArgv, cliFile, ...daemonArgs] : [cliFile, ...daemonArgs];
  return { exe: process.execPath, args: execArgs };
}

function writeLastRunLog(lines: string[], summary: string): string {
  const dir = getHomeStateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logPath = getLastRunLogPath();
  const content = [
    `# Headless Cinema Watchdog Failure Report (v${HARNESS_VERSION})`,
    `Timestamp: ${new Date().toISOString()}`,
    `Summary: ${summary}`,
    "",
    "--- Last Captured Host Output ---",
    ...lines,
    "",
  ].join("\n");
  fs.writeFileSync(logPath, content, "utf-8");
  return logPath;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Supervise `hc-host` (inspired by `dsh-Go`'s `run.mjs`):
 * - Exit code `0` (clean stop) or `3` (healthy existing host reused) -> watchdog exits cleanly.
 * - Unexpected crash -> backoff restart `1s -> 2s -> 5s -> 15s`.
 * - 3 consecutive cold-start failures -> stop retrying and dump diagnostic log to `~/.headless-cinema/last-run.log`.
 */
export async function runWatchdog(options: WatchdogOptions = {}): Promise<number> {
  const target = options.spawnTarget || buildDefaultSpawnTarget(options);
  const backoff = options.backoffMs || BACKOFF_MS;
  const coldWindow = options.coldStartWindowMs ?? COLD_START_WINDOW_MS;

  const stopController = new AbortController();
  let activeChild: ChildProcess | null = null;
  let stopping = false;

  const onSignal = (sig: NodeJS.Signals) => {
    stopping = true;
    stopController.abort();
    if (activeChild && !activeChild.killed) {
      try {
        activeChild.kill(sig);
      } catch {
        // ignore
      }
    }
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  let backoffIdx = 0;
  let consecutiveColdFailures = 0;
  const logRing: string[] = [];

  const pushLog = (chunk: string) => {
    for (const line of chunk.split(/\r?\n/)) {
      if (!line) continue;
      logRing.push(line);
      if (logRing.length > MAX_LOG_RING) logRing.shift();
    }
  };

  try {
    while (!stopping) {
      const startedAt = Date.now();
      const child = spawn(target.exe, target.args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
        windowsHide: true,
      });
      activeChild = child;

      child.stdout?.on("data", (d: Buffer) => {
        const txt = d.toString("utf-8");
        process.stdout.write(txt);
        pushLog(txt);
      });
      child.stderr?.on("data", (d: Buffer) => {
        const txt = d.toString("utf-8");
        process.stderr.write(txt);
        pushLog(txt);
      });

      const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolve) => {
          child.once("error", (err) => {
            pushLog(`[watchdog spawn error] ${err.message}`);
            resolve({ code: 1, signal: null });
          });
          child.once("exit", (exitCode, exitSignal) => {
            resolve({ code: exitCode, signal: exitSignal });
          });
        },
      );

      activeChild = null;
      if (stopping) return 0;

      if (code === 0) {
        return 0;
      }
      if (code === EXIT_CODE_EXISTING_HOST) {
        console.log("[watchdog] Healthy hc-host already running (exit 3). Reusing existing host.");
        return EXIT_CODE_EXISTING_HOST;
      }

      const uptimeMs = Date.now() - startedAt;
      if (uptimeMs >= coldWindow) {
        consecutiveColdFailures = 0;
        backoffIdx = 0;
      } else {
        consecutiveColdFailures += 1;
      }

      const crashDesc = `hc-host exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"}, uptime=${uptimeMs}ms)`;
      pushLog(`[watchdog] ${crashDesc}`);

      if (consecutiveColdFailures >= MAX_CONSECUTIVE_COLD_FAILURES) {
        const summary = `${crashDesc}; aborted after ${consecutiveColdFailures} consecutive cold-start failures.`;
        const logPath = writeLastRunLog(logRing, summary);
        console.error(`[watchdog] ${summary}`);
        console.error(`[watchdog] Diagnostic log written to: ${logPath}`);
        return 1;
      }

      const delayMs = backoff[Math.min(backoffIdx, backoff.length - 1)];
      backoffIdx = Math.min(backoffIdx + 1, backoff.length - 1);
      console.error(`[watchdog] ${crashDesc}. Restarting in ${delayMs}ms...`);
      await sleep(delayMs, stopController.signal);
    }
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
