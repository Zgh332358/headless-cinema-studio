import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentMessage, ThinkingLevel } from "@mariozechner/pi-agent-core";
import { loadPersistedState } from "./store.js";
import type {
  BotBranch,
  BotRole,
  ConsoleEvent,
  DispatchRecord,
  PersistedBotSnapshot,
  PersistedHarnessState,
  ProviderConfig,
} from "./types.js";

const STUDIO_DIR = ".studio";
const DB_FILE_NAME = "harness.db";

export function sqliteDbPath(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), STUDIO_DIR, DB_FILE_NAME);
}

/**
 * Strip `apiKey` from any provider config before persistence.
 * API keys live strictly in memory (or OS keychain) and MUST NEVER touch SQLite.
 */
export function stripApiKey(cfg: Partial<ProviderConfig>): Omit<ProviderConfig, "apiKey"> {
  return {
    provider: String(cfg.provider || "stepfun"),
    modelId: String(cfg.modelId || "step-5"),
    ...(cfg.baseUrl !== undefined && String(cfg.baseUrl).trim() ? { baseUrl: String(cfg.baseUrl).trim() } : {}),
    ...(cfg.mode === "builtin" || cfg.mode === "custom" ? { mode: cfg.mode } : {}),
    ...(cfg.api === "openai-completions" || cfg.api === "anthropic-messages" ? { api: cfg.api } : {}),
  };
}

/**
 * Strip inline base64 image payloads from Pi Agent messages before persisting to SQLite,
 * keeping a compact text placeholder with the original relative path when available.
 */
export function stripImagePayloads(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((rawMsg) => {
    const msg = rawMsg as Record<string, any>;
    if (!msg || typeof msg !== "object" || !Array.isArray(msg.content)) {
      return rawMsg;
    }

    const pathHint =
      typeof msg.details?.path === "string" && msg.details.path.trim()
        ? msg.details.path.trim()
        : undefined;

    let changed = false;
    const nextContent = msg.content.map((part: any) => {
      if (part && typeof part === "object" && part.type === "image") {
        changed = true;
        const label = pathHint
          ? `[image omitted from sqlite persistence: ${pathHint}]`
          : `[image omitted from sqlite persistence (${part.mimeType || "image"})]`;
        return { type: "text", text: label };
      }
      return part;
    });

    if (!changed) return rawMsg;
    return { ...msg, content: nextContent } as AgentMessage;
  });
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      role_json TEXT NOT NULL,
      active_branch_id TEXT NOT NULL,
      cost_usd REAL NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      guardrail_blocks INTEGER NOT NULL DEFAULT 0,
      has_custom_model INTEGER NOT NULL DEFAULT 0,
      provider_config_json TEXT NOT NULL,
      thinking_level TEXT NOT NULL,
      extra_system_prompt TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS branches (
      bot_id TEXT NOT NULL,
      id TEXT NOT NULL,
      label TEXT NOT NULL,
      parent_branch_id TEXT,
      created_at INTEGER NOT NULL,
      messages_json TEXT NOT NULL,
      PRIMARY KEY (bot_id, id),
      FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      meta_json TEXT,
      FOREIGN KEY (bot_id, branch_id) REFERENCES branches(bot_id, id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_events_bot_branch_ts
      ON events(bot_id, branch_id, ts);

    CREATE TABLE IF NOT EXISTS dispatches (
      dispatch_id TEXT PRIMARY KEY,
      parent_bot_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      bot_name TEXT NOT NULL,
      task TEXT NOT NULL,
      ok INTEGER NOT NULL,
      gate_ok INTEGER NOT NULL,
      gate_code TEXT NOT NULL,
      gate_reason TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      cost_usd REAL NOT NULL,
      guardrail_blocks INTEGER NOT NULL,
      first_line TEXT NOT NULL,
      summary TEXT NOT NULL,
      truncated INTEGER NOT NULL,
      total_chars INTEGER NOT NULL,
      full_output TEXT NOT NULL,
      error TEXT,
      created_at INTEGER NOT NULL,
      finished_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_dispatches_created_at
      ON dispatches(created_at DESC);
  `);
}

export class SqliteHarnessStore {
  private projectRoot: string;
  private db: DatabaseSync | null = null;
  private writeCounter = 0;

  constructor(projectRoot: string) {
    this.projectRoot = projectRoot ? path.resolve(projectRoot) : "";
  }

  public get dbPath(): string {
    return this.projectRoot ? sqliteDbPath(this.projectRoot) : "";
  }

  private ensureOpen(): DatabaseSync {
    if (this.db) return this.db;
    if (!this.projectRoot || !fs.existsSync(this.projectRoot)) {
      throw new Error(`Project directory does not exist: ${this.projectRoot}`);
    }
    const dir = path.join(this.projectRoot, STUDIO_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(path.join(dir, DB_FILE_NAME));
    initSchema(db);
    this.db = db;
    return db;
  }

  public checkpointWal(
    mode: "PASSIVE" | "TRUNCATE" = "TRUNCATE",
  ): { busy: number; log: number; checkpointed: number } | null {
    if (!this.db) return null;
    try {
      const row = this.db.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as
        | { busy?: number; log?: number; checkpointed?: number }
        | undefined;
      if (!row) return null;
      return {
        busy: Number(row.busy ?? 0),
        log: Number(row.log ?? 0),
        checkpointed: Number(row.checkpointed ?? 0),
      };
    } catch {
      return null;
    }
  }

  private maybePeriodicCheckpoint(): void {
    this.writeCounter += 1;
    if (this.writeCounter % 40 === 0) {
      this.checkpointWal("PASSIVE");
    }
  }

  public close(): void {
    if (this.db) {
      try {
        this.checkpointWal("TRUNCATE");
      } catch {
        // ignore checkpoint errors on shutdown
      }
      try {
        this.db.close();
      } catch {
        // ignore close errors
      }
      this.db = null;
    }
  }

  /**
   * Load persisted state from `<projectRoot>/.studio/harness.db`.
   * If SQLite does not yet exist, smoothly migrates legacy `.studio/harness-state.json`
   * if present. Never creates `.studio/` when neither file exists.
   */
  public loadState(allowMigration = true): PersistedHarnessState | null {
    if (!this.projectRoot || !fs.existsSync(this.projectRoot)) return null;

    const dbFile = this.dbPath;
    if (!fs.existsSync(dbFile)) {
      const legacy = loadPersistedState(this.projectRoot);
      if (!legacy) return null;
      const sanitized: PersistedHarnessState = {
        schemaVersion: 1,
        savedAt: legacy.savedAt || Date.now(),
        globalConfig: {
          high: stripApiKey(legacy.globalConfig?.high || {}),
          fast: stripApiKey(legacy.globalConfig?.fast || {}),
          ...(legacy.globalConfig?.fallbackVision?.provider && legacy.globalConfig?.fallbackVision?.modelId
            ? { fallbackVision: stripApiKey(legacy.globalConfig.fallbackVision) }
            : {}),
        },
        bots: (legacy.bots || []).map((b) => ({
          ...b,
          providerConfig: stripApiKey(b.providerConfig || {}),
          branches: (b.branches || []).map((br) => ({
            ...br,
            messages: stripImagePayloads(br.messages || []),
          })),
        })),
      };
      if (allowMigration) {
        this.saveState(sanitized);
      }
      return sanitized;
    }

    const db = this.ensureOpen();
    const metaRows = db.prepare("SELECT key, value FROM meta").all() as { key: string; value: string }[];
    const metaMap = new Map(metaRows.map((r) => [r.key, r.value]));

    const globalRaw = metaMap.get("global_config");
    let globalConfig: PersistedHarnessState["globalConfig"] = {
      high: { provider: "stepfun", modelId: "step-5", baseUrl: "https://api.stepfun.com/v1" },
      fast: { provider: "stepfun", modelId: "step-2-mini", baseUrl: "https://api.stepfun.com/v1" },
    };
    if (globalRaw) {
      try {
        const parsed = JSON.parse(globalRaw);
        globalConfig = {
          high: stripApiKey(parsed?.high || globalConfig.high),
          fast: stripApiKey(parsed?.fast || globalConfig.fast),
          ...(parsed?.fallbackVision?.provider && parsed?.fallbackVision?.modelId
            ? { fallbackVision: stripApiKey(parsed.fallbackVision) }
            : {}),
        };
      } catch {
        // use defaults
      }
    }

    const profilesRaw = metaMap.get("provider_profiles");
    let providerProfiles: PersistedHarnessState["providerProfiles"] | undefined;
    if (profilesRaw) {
      try {
        const parsed = JSON.parse(profilesRaw);
        if (Array.isArray(parsed)) providerProfiles = parsed;
      } catch {
        // ignore corrupt provider_profiles
      }
    }

    const botRows = db
      .prepare("SELECT * FROM bots ORDER BY sort_order ASC, rowid ASC")
      .all() as Record<string, any>[];
    if (botRows.length === 0) return null;

    const branchStmt = db.prepare(
      "SELECT * FROM branches WHERE bot_id = ? ORDER BY created_at ASC, rowid ASC",
    );
    const eventStmt = db.prepare(
      "SELECT * FROM events WHERE bot_id = ? AND branch_id = ? ORDER BY ts ASC, rowid ASC",
    );

    const bots: PersistedBotSnapshot[] = [];
    for (const row of botRows) {
      const role = JSON.parse(String(row.role_json)) as BotRole;
      const providerConfig = stripApiKey(JSON.parse(String(row.provider_config_json)));
      const brRows = branchStmt.all(role.id) as Record<string, any>[];

      const branches: BotBranch[] = brRows.map((br) => {
        const evRows = eventStmt.all(role.id, String(br.id)) as Record<string, any>[];
        const events: ConsoleEvent[] = evRows.map((ev) => ({
          id: String(ev.id),
          ts: Number(ev.ts),
          botId: String(ev.bot_id),
          branchId: String(ev.branch_id),
          kind: String(ev.kind) as ConsoleEvent["kind"],
          title: String(ev.title),
          body: String(ev.body),
          ...(ev.meta_json ? { meta: JSON.parse(String(ev.meta_json)) } : {}),
        }));
        return {
          id: String(br.id),
          label: String(br.label),
          parentBranchId: br.parent_branch_id ? String(br.parent_branch_id) : null,
          createdAt: Number(br.created_at),
          messages: JSON.parse(String(br.messages_json)) as AgentMessage[],
          events,
        };
      });

      bots.push({
        role,
        activeBranchId: String(row.active_branch_id),
        branches,
        costUsd: Number(row.cost_usd || 0),
        inputTokens: Number(row.input_tokens || 0),
        outputTokens: Number(row.output_tokens || 0),
        guardrailBlocks: Number(row.guardrail_blocks || 0),
        hasCustomModel: Boolean(row.has_custom_model),
        providerConfig,
        thinkingLevel: String(row.thinking_level) as ThinkingLevel,
        extraSystemPrompt: String(row.extra_system_prompt || ""),
      });
    }

    const activePresetRaw = metaMap.get("active_preset");
    const activePreset =
      activePresetRaw === "compact-7" || activePresetRaw === "cinema-22"
        ? activePresetRaw
        : undefined;
    const maxConcRaw = Number(metaMap.get("max_concurrent_dispatches"));
    const maxConcurrentDispatches =
      Number.isFinite(maxConcRaw) && maxConcRaw >= 1 ? Math.round(maxConcRaw) : undefined;

    return {
      schemaVersion: 1,
      savedAt: Number(metaMap.get("saved_at") || Date.now()),
      ...(activePreset ? { activePreset } : {}),
      ...(maxConcurrentDispatches ? { maxConcurrentDispatches } : {}),
      globalConfig,
      ...(providerProfiles ? { providerProfiles } : {}),
      bots,
    };
  }

  public saveState(state: PersistedHarnessState): string {
    if (!this.projectRoot || !fs.existsSync(this.projectRoot)) return "";
    const db = this.ensureOpen();
    const now = state.savedAt || Date.now();

    const safeGlobal = {
      high: stripApiKey(state.globalConfig.high),
      fast: stripApiKey(state.globalConfig.fast),
      ...(state.globalConfig.fallbackVision?.provider && state.globalConfig.fallbackVision?.modelId
        ? { fallbackVision: stripApiKey(state.globalConfig.fallbackVision) }
        : {}),
    };

    const upsertMeta = db.prepare(
      "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
    );
    const insertBot = db.prepare(`
      INSERT INTO bots (
        id, role_json, active_branch_id, cost_usd, input_tokens, output_tokens,
        guardrail_blocks, has_custom_model, provider_config_json, thinking_level,
        extra_system_prompt, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertBranch = db.prepare(`
      INSERT INTO branches (bot_id, id, label, parent_branch_id, created_at, messages_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertEvent = db.prepare(`
      INSERT OR REPLACE INTO events (id, bot_id, branch_id, ts, kind, title, body, meta_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    db.exec("BEGIN IMMEDIATE");
    try {
      upsertMeta.run("schema_version", String(state.schemaVersion), now);
      upsertMeta.run("saved_at", String(now), now);
      if (state.activePreset) {
        upsertMeta.run("active_preset", state.activePreset, now);
      }
      if (typeof state.maxConcurrentDispatches === "number" && state.maxConcurrentDispatches >= 1) {
        upsertMeta.run("max_concurrent_dispatches", String(Math.round(state.maxConcurrentDispatches)), now);
      }
      upsertMeta.run("global_config", JSON.stringify(safeGlobal), now);
      if (state.providerProfiles) {
        upsertMeta.run("provider_profiles", JSON.stringify(state.providerProfiles), now);
      }

      // Replace bots/branches/events transactionally (dispatches table is preserved independently)
      db.exec("DELETE FROM events; DELETE FROM branches; DELETE FROM bots;");

      state.bots.forEach((bot, idx) => {
        const safeProvider = stripApiKey(bot.providerConfig);
        insertBot.run(
          bot.role.id,
          JSON.stringify(bot.role),
          bot.activeBranchId,
          bot.costUsd,
          bot.inputTokens,
          bot.outputTokens,
          bot.guardrailBlocks,
          bot.hasCustomModel ? 1 : 0,
          JSON.stringify(safeProvider),
          bot.thinkingLevel,
          bot.extraSystemPrompt || "",
          idx,
        );

        for (const br of bot.branches) {
          const cleanMessages = stripImagePayloads(br.messages || []);
          insertBranch.run(
            bot.role.id,
            br.id,
            br.label,
            br.parentBranchId,
            br.createdAt,
            JSON.stringify(cleanMessages),
          );

          for (const ev of br.events.slice(-300)) {
            insertEvent.run(
              ev.id,
              bot.role.id,
              br.id,
              ev.ts,
              ev.kind,
              ev.title,
              ev.body,
              ev.meta ? JSON.stringify(ev.meta) : null,
            );
          }
        }
      });

      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    this.maybePeriodicCheckpoint();
    return this.dbPath;
  }

  /**
   * Incrementally persist global metadata (`meta` table only) without touching bots/branches/events.
   */
  public saveMeta(
    state: Pick<
      PersistedHarnessState,
      "schemaVersion" | "savedAt" | "activePreset" | "maxConcurrentDispatches" | "globalConfig" | "providerProfiles"
    >,
  ): void {
    if (!this.projectRoot || !fs.existsSync(this.projectRoot)) return;
    const db = this.ensureOpen();
    const now = state.savedAt || Date.now();
    const safeGlobal = {
      high: stripApiKey(state.globalConfig.high),
      fast: stripApiKey(state.globalConfig.fast),
      ...(state.globalConfig.fallbackVision?.provider && state.globalConfig.fallbackVision?.modelId
        ? { fallbackVision: stripApiKey(state.globalConfig.fallbackVision) }
        : {}),
    };
    const upsertMeta = db.prepare(
      "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      upsertMeta.run("schema_version", String(state.schemaVersion), now);
      upsertMeta.run("saved_at", String(now), now);
      if (state.activePreset) {
        upsertMeta.run("active_preset", state.activePreset, now);
      }
      if (typeof state.maxConcurrentDispatches === "number" && state.maxConcurrentDispatches >= 1) {
        upsertMeta.run("max_concurrent_dispatches", String(Math.round(state.maxConcurrentDispatches)), now);
      }
      upsertMeta.run("global_config", JSON.stringify(safeGlobal), now);
      if (state.providerProfiles) {
        upsertMeta.run("provider_profiles", JSON.stringify(state.providerProfiles), now);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    this.maybePeriodicCheckpoint();
  }

  /**
   * Incrementally upsert a single bot's state (and optionally its branch `messages_json` and/or
   * newly-emitted `events`) using `ON CONFLICT DO UPDATE` so untouched bots & 70MB+ histories
   * are NEVER rewritten on routine tool events.
   */
  public saveBotIncremental(
    bot: PersistedBotSnapshot,
    sortOrder: number,
    options?: {
      includeMessages?: boolean;
      branchIds?: string[];
      eventsToAppend?: ConsoleEvent[];
    },
  ): void {
    if (!this.projectRoot || !fs.existsSync(this.projectRoot)) return;
    const db = this.ensureOpen();
    const safeProvider = stripApiKey(bot.providerConfig);
    const includeMessages = options?.includeMessages === true;
    const targetBranchIds = options?.branchIds ? new Set(options.branchIds) : null;
    const eventsToAppend = options?.eventsToAppend || [];

    const upsertBotStmt = db.prepare(`
      INSERT INTO bots (
        id, role_json, active_branch_id, cost_usd, input_tokens, output_tokens,
        guardrail_blocks, has_custom_model, provider_config_json, thinking_level,
        extra_system_prompt, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        role_json = excluded.role_json,
        active_branch_id = excluded.active_branch_id,
        cost_usd = excluded.cost_usd,
        input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens,
        guardrail_blocks = excluded.guardrail_blocks,
        has_custom_model = excluded.has_custom_model,
        provider_config_json = excluded.provider_config_json,
        thinking_level = excluded.thinking_level,
        extra_system_prompt = excluded.extra_system_prompt,
        sort_order = excluded.sort_order
    `);

    const ensureBranchStmt = db.prepare(`
      INSERT OR IGNORE INTO branches (bot_id, id, label, parent_branch_id, created_at, messages_json)
      VALUES (?, ?, ?, ?, ?, '[]')
    `);

    const upsertBranchMsgStmt = db.prepare(`
      INSERT INTO branches (bot_id, id, label, parent_branch_id, created_at, messages_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(bot_id, id) DO UPDATE SET
        label = excluded.label,
        parent_branch_id = excluded.parent_branch_id,
        messages_json = excluded.messages_json
    `);

    const insertEventStmt = db.prepare(`
      INSERT OR REPLACE INTO events (id, bot_id, branch_id, ts, kind, title, body, meta_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const pruneEventsStmt = db.prepare(`
      DELETE FROM events
      WHERE bot_id = ? AND branch_id = ?
        AND id NOT IN (
          SELECT id FROM events
          WHERE bot_id = ? AND branch_id = ?
          ORDER BY ts DESC, rowid DESC
          LIMIT 300
        )
    `);

    const touchSavedAtStmt = db.prepare(
      "INSERT INTO meta (key, value, updated_at) VALUES ('saved_at', ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
    );

    const now = Date.now();
    db.exec("BEGIN IMMEDIATE");
    try {
      upsertBotStmt.run(
        bot.role.id,
        JSON.stringify(bot.role),
        bot.activeBranchId,
        bot.costUsd,
        bot.inputTokens,
        bot.outputTokens,
        bot.guardrailBlocks,
        bot.hasCustomModel ? 1 : 0,
        JSON.stringify(safeProvider),
        bot.thinkingLevel,
        bot.extraSystemPrompt || "",
        sortOrder,
      );

      for (const br of bot.branches) {
        if (includeMessages && (!targetBranchIds || targetBranchIds.has(br.id))) {
          const cleanMessages = stripImagePayloads(br.messages || []);
          upsertBranchMsgStmt.run(
            bot.role.id,
            br.id,
            br.label,
            br.parentBranchId,
            br.createdAt,
            JSON.stringify(cleanMessages),
          );
        } else {
          ensureBranchStmt.run(
            bot.role.id,
            br.id,
            br.label,
            br.parentBranchId,
            br.createdAt,
          );
        }
      }

      const touchedBranches = new Set<string>();
      for (const ev of eventsToAppend) {
        insertEventStmt.run(
          ev.id,
          bot.role.id,
          ev.branchId,
          ev.ts,
          ev.kind,
          ev.title,
          ev.body,
          ev.meta ? JSON.stringify(ev.meta) : null,
        );
        touchedBranches.add(ev.branchId);
      }

      for (const brId of touchedBranches) {
        pruneEventsStmt.run(bot.role.id, brId, bot.role.id, brId);
      }

      touchSavedAtStmt.run(String(now), now);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    this.maybePeriodicCheckpoint();
  }

  public deleteBot(botId: string): void {
    if (!this.projectRoot || !fs.existsSync(this.projectRoot)) return;
    const db = this.ensureOpen();
    db.prepare("DELETE FROM bots WHERE id = ?").run(botId);
    this.maybePeriodicCheckpoint();
  }

  public saveDispatch(record: DispatchRecord): void {
    if (!this.projectRoot || !fs.existsSync(this.projectRoot)) return;
    const db = this.ensureOpen();
    db.prepare(`
      INSERT OR REPLACE INTO dispatches (
        dispatch_id, parent_bot_id, bot_id, bot_name, task, ok, gate_ok, gate_code,
        gate_reason, status, attempts, cost_usd, guardrail_blocks, first_line,
        summary, truncated, total_chars, full_output, error, created_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.dispatchId,
      record.parentBotId,
      record.botId,
      record.botName,
      record.task,
      record.ok ? 1 : 0,
      record.gateOk ? 1 : 0,
      record.gateCode,
      record.gateReason,
      record.status,
      record.attempts,
      record.costUsd,
      record.guardrailBlocks,
      record.firstLine,
      record.summary,
      record.truncated ? 1 : 0,
      record.totalChars,
      record.fullOutput,
      record.error ?? null,
      record.createdAt,
      record.finishedAt,
    );
  }

  public getDispatch(dispatchId: string): DispatchRecord | null {
    if (!this.projectRoot || !fs.existsSync(this.dbPath)) return null;
    const db = this.ensureOpen();
    const row = db
      .prepare("SELECT * FROM dispatches WHERE dispatch_id = ?")
      .get(dispatchId) as Record<string, any> | undefined;
    return row ? this.rowToDispatch(row) : null;
  }

  public listDispatches(limit = 50): DispatchRecord[] {
    if (!this.projectRoot || !fs.existsSync(this.dbPath)) return [];
    const db = this.ensureOpen();
    const rows = db
      .prepare("SELECT * FROM dispatches ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Record<string, any>[];
    return rows.map((r) => this.rowToDispatch(r));
  }

  private rowToDispatch(row: Record<string, any>): DispatchRecord {
    return {
      dispatchId: String(row.dispatch_id),
      parentBotId: String(row.parent_bot_id),
      botId: String(row.bot_id),
      botName: String(row.bot_name),
      task: String(row.task),
      ok: Boolean(row.ok),
      gateOk: Boolean(row.gate_ok),
      gateCode: String(row.gate_code),
      gateReason: String(row.gate_reason),
      status: String(row.status) as DispatchRecord["status"],
      attempts: Number(row.attempts),
      costUsd: Number(row.cost_usd),
      guardrailBlocks: Number(row.guardrail_blocks),
      firstLine: String(row.first_line),
      summary: String(row.summary),
      truncated: Boolean(row.truncated),
      totalChars: Number(row.total_chars),
      fullOutput: String(row.full_output),
      ...(row.error ? { error: String(row.error) } : {}),
      createdAt: Number(row.created_at),
      finishedAt: Number(row.finished_at),
    };
  }
}
