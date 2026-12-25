import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { HostRecord, UserPrefs } from "./types.js";

export const HARNESS_VERSION = "0.2.0";
export const EXIT_CODE_EXISTING_HOST = 3;

/**
 * Global user state directory (`~/.headless-cinema`), overridable via `HC_HOME_DIR`
 * for isolated testing or portable deployments.
 */
export function getHomeStateDir(): string {
  const override = process.env.HC_HOME_DIR?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), ".headless-cinema");
}

export function getHostFilePath(): string {
  return path.join(getHomeStateDir(), "host.json");
}

export function getPrefsFilePath(): string {
  return path.join(getHomeStateDir(), "prefs.json");
}

export function getLastRunLogPath(): string {
  return path.join(getHomeStateDir(), "last-run.log");
}

/**
 * Resolve a domain resource pack directory without any personal hardcoded paths.
 * Priority:
 *  1. `HC_RESOURCES_DIR` env var (`<dir>/packs/<packId>` or `<dir>` if direct)
 *  2. Bundled/repo `resources/packs/<packId>`
 *  3. User override `~/.headless-cinema/packs/<packId>`
 */
export function resolvePackDir(packId = "blender-pov"): string | null {
  const candidates: string[] = [];

  const envDir = process.env.HC_RESOURCES_DIR?.trim();
  if (envDir) {
    candidates.push(path.join(envDir, "packs", packId));
    candidates.push(path.resolve(envDir));
  }

  // Relative to packages/harness/src -> repo root resources/packs/<packId>
  const pkgRoot = path.resolve(import.meta.dirname, "..");
  const repoRoot = path.resolve(pkgRoot, "..", "..");
  candidates.push(path.join(repoRoot, "resources", "packs", packId));
  candidates.push(path.join(pkgRoot, "resources", "packs", packId));
  candidates.push(path.join(process.cwd(), "resources", "packs", packId));
  candidates.push(path.join(getHomeStateDir(), "packs", packId));

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "crew.json")) ||
      fs.existsSync(path.join(dir, "skills")) ||
      fs.existsSync(path.join(dir, "template"))
    ) {
      return dir;
    }
  }
  return null;
}

export function generateHostToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === "EPERM";
  }
}

export function readHostRecord(): HostRecord | null {
  const file = getHostFilePath();
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as HostRecord;
    if (parsed && typeof parsed.port === "number" && typeof parsed.pid === "number") {
      return parsed;
    }
  } catch {
    // ignore corrupt host.json
  }
  return null;
}

/**
 * Atomically write `host.json` with 0600 permissions so only the local user can read the token.
 */
export function writeHostRecord(record: HostRecord): string {
  const dir = getHomeStateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = getHostFilePath();
  const tmp = path.join(dir, `.host.json.tmp.${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // chmod is best-effort on Windows
  }
  return target;
}

/**
 * Remove `host.json` only if it still belongs to `expectedPid` (never delete another healthy host's lock).
 */
export function removeHostRecordIfOwned(expectedPid: number): void {
  const curr = readHostRecord();
  if (curr && curr.pid === expectedPid) {
    try {
      fs.unlinkSync(getHostFilePath());
    } catch {
      // ignore
    }
  }
}

export interface HealthProbeResult {
  ok: boolean;
  version?: string;
  pid?: number;
  port?: number;
  projectRoot?: string;
}

export async function probeHostHealth(
  host: string,
  port: number,
  timeoutMs = 1500,
): Promise<HealthProbeResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${host}:${port}/api/health`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as HealthProbeResult;
    return data?.ok ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function detectExistingHost(
  expectedVersion = HARNESS_VERSION,
): Promise<
  | { status: "running"; record: HostRecord; health: HealthProbeResult }
  | { status: "stale_cleaned" }
  | { status: "none" }
> {
  const record = readHostRecord();
  if (!record) return { status: "none" };

  const alive = isProcessAlive(record.pid);
  if (alive) {
    const health = await probeHostHealth(record.host || "127.0.0.1", record.port);
    if (health && (!expectedVersion || !health.version || health.version === expectedVersion)) {
      return { status: "running", record, health };
    }
  }

  // Dead PID or unhealthy stale lock -> clean up and take over
  try {
    fs.unlinkSync(getHostFilePath());
  } catch {
    // ignore
  }
  return { status: "stale_cleaned" };
}

export function findAvailablePort(
  preferredPort: number,
  host = "127.0.0.1",
  maxTries = 25,
): Promise<number> {
  const tryBind = (port: number): Promise<number | null> =>
    new Promise((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.once("error", () => resolve(null));
      srv.listen(port, host, () => {
        const addr = srv.address();
        const bound = typeof addr === "object" && addr ? addr.port : port;
        srv.close(() => resolve(bound));
      });
    });

  return (async () => {
    if (preferredPort === 0) {
      const bound = await tryBind(0);
      if (bound !== null) return bound;
      throw new Error("Unable to bind an ephemeral localhost port");
    }
    for (let i = 0; i < maxTries; i++) {
      const candidate = preferredPort + i;
      const bound = await tryBind(candidate);
      if (bound !== null) return bound;
    }
    throw new Error(`No available port in range ${preferredPort}-${preferredPort + maxTries - 1}`);
  })();
}

/**
 * Strict CORS policy: allow ONLY localhost, 127.0.0.1, and Tauri local origins.
 */
export function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  return (
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin) ||
    /^tauri:\/\/localhost$/i.test(origin) ||
    /^https?:\/\/tauri\.localhost$/i.test(origin)
  );
}

export function readUserPrefs(): UserPrefs {
  const file = getPrefsFilePath();
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as UserPrefs;
  } catch {
    return {};
  }
}

export function writeUserPrefs(patch: Partial<UserPrefs>): UserPrefs {
  const dir = getHomeStateDir();
  fs.mkdirSync(dir, { recursive: true });
  const prev = readUserPrefs();
  const next: UserPrefs = { ...prev, ...patch };
  fs.writeFileSync(getPrefsFilePath(), JSON.stringify(next, null, 2), "utf-8");
  return next;
}

export function saveLastProjectRoot(projectRoot: string): void {
  const root = projectRoot.trim();
  if (!root) return;
  const prefs = readUserPrefs();
  const recent = [root, ...(prefs.recentProjects || []).filter((p) => p !== root)].slice(0, 10);
  writeUserPrefs({ lastProjectRoot: root, recentProjects: recent });
}

/**
 * Default project workspace resolution (zero personal path hardcoding):
 *  1. `HC_PROJECT_ROOT` env var (if existing directory)
 *  2. `~/.headless-cinema/prefs.json` `lastProjectRoot` (if existing directory)
 *  3. `""` (empty state -> UI guides user to create or open a project)
 */
export function resolveDefaultProjectRoot(): string {
  const envRoot = process.env.HC_PROJECT_ROOT?.trim();
  if (envRoot && fs.existsSync(envRoot)) return path.resolve(envRoot);

  const prefs = readUserPrefs();
  if (prefs.lastProjectRoot && fs.existsSync(prefs.lastProjectRoot)) {
    return path.resolve(prefs.lastProjectRoot);
  }
  return "";
}
