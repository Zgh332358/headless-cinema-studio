import fs from "node:fs";
import path from "node:path";

const WATCH_REL_DIRS = [
  "stills",
  "board/check",
  "board/status",
  "publish",
  "render",
  "audio",
  "review",
];

/**
 * Lightweight debounced filesystem watcher on key studio output folders.
 * Pushes instant SSE `state_dirty` events when Blender/Bots write stills,
 * check reports, audio masters, or render frames.
 */
export class ProjectFileWatcher {
  private watchers: fs.FSWatcher[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private onDirty: (reason: string) => void;

  constructor(onDirty: (reason: string) => void) {
    this.onDirty = onDirty;
  }

  public watch(projectRoot: string): void {
    this.close();
    const root = path.resolve(projectRoot);
    if (!fs.existsSync(root)) return;

    const trigger = (relDir: string, filename?: string | Buffer | null) => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        const name = filename ? String(filename) : "";
        this.onDirty(name ? `${relDir}/${name}` : relDir);
      }, 350);
    };

    for (const rel of WATCH_REL_DIRS) {
      const full = path.join(root, rel);
      if (!fs.existsSync(full)) continue;
      try {
        // On Windows/macOS `recursive: true` catches nested stills/ASM/round_1_dev/ updates natively.
        const w = fs.watch(full, { recursive: process.platform === "win32" || process.platform === "darwin" }, (_evt, fn) => {
          trigger(rel, fn);
        });
        w.on("error", () => {
          // ignore transient watch errors (e.g. folder deleted during recreate)
        });
        this.watchers.push(w);
      } catch {
        // fallback silently if OS cannot watch a specific subfolder
      }
    }
  }

  public close(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.watchers = [];
  }
}
