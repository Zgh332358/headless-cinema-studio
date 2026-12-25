import fs from "node:fs";
import path from "node:path";
import type { PersistedHarnessState } from "./types.js";

const STATE_DIR_NAME = ".studio";
const STATE_FILE_NAME = "harness-state.json";

export function stateFilePath(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), STATE_DIR_NAME, STATE_FILE_NAME);
}

/**
 * Load persisted harness state (branches, events, per-bot config, cost ledger).
 * API keys are NEVER written to or loaded from this file.
 */
export function loadPersistedState(projectRoot: string): PersistedHarnessState | null {
  const file = stateFilePath(projectRoot);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as PersistedHarnessState;
    if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.bots)) {
      return parsed;
    }
  } catch {
    // Ignore corrupted cache and fall back cleanly
  }
  return null;
}

/**
 * Atomic persistence via temp file + rename so crashes never corrupt state.
 */
export function savePersistedState(projectRoot: string, state: PersistedHarnessState): string {
  const root = path.resolve(projectRoot);
  if (!fs.existsSync(root)) return "";
  const dir = path.join(root, STATE_DIR_NAME);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, STATE_FILE_NAME);
  const tmp = path.join(dir, `.${STATE_FILE_NAME}.tmp.${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf-8");
  fs.renameSync(tmp, target);
  return target;
}
