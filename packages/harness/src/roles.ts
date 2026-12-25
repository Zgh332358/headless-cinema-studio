import fs from "node:fs";
import path from "node:path";
import { resolvePackDir } from "./host.js";
import type { AddBuilderBotInput, BotRole, CrewPresetId } from "./types.js";

export function buildAreaWritePrefixes(areas: string[]): string[] {
  const out: string[] = [];
  for (const raw of areas) {
    const a = raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
    if (!a) continue;
    out.push(
      `work/${a}/`,
      `stills/${a}/`,
      `publish/${a}.blend`,
      `publish/.${a}.tmp.blend`,
      `board/status/${a}.md`,
    );
  }
  out.push("board/inbox/");
  return out;
}

const FALLBACK_ROSTER: BotRole[] = [
  {
    id: "DIRECTOR",
    name: "总控导演",
    title: "总控编排 · MANAGER / ASM",
    isPrimary: true,
    avatar: "导",
    accent: "#e5e7eb",
    areas: [],
    modelTier: "high",
    skillName: "headless-cinema",
    budgetUsd: 1.2,
    requiredGate: "none",
    allowedWritePrefixes: [
      "config.json",
      "CONTRACT.md",
      "core/",
      "briefs/",
      "board/",
      "stills/greybox/",
      "stills/ASM/",
      "render/",
      "assets/",
    ],
    description: "统筹全局契约、坐标、灰盒验证、并行派活、快照冻结与批渲门禁",
  },
  {
    id: "LIGHT",
    name: "灯光指导",
    title: "灯光与曝光 · HDRI / EXR",
    avatar: "光",
    accent: "#f59e0b",
    areas: ["LIGHT"],
    modelTier: "high",
    skillName: "hc-light",
    budgetUsd: 0.6,
    requiredGate: "blender_check",
    allowedWritePrefixes: [
      "work/LIGHT/",
      "stills/LIGHT/",
      "publish/LIGHT.blend",
      "publish/.LIGHT.tmp.blend",
      "core/luminance.json",
      "core/eye.json",
      "board/status/LIGHT.md",
      "board/inbox/",
    ],
    description: "4K PureSky HDRI 方位对齐、物理夕阳、EXR 光比标定与瞳孔适应曲线",
  },
  {
    id: "SOUND",
    name: "声音设计",
    title: "3D 实录空间音频 · 频谱盲审",
    avatar: "声",
    accent: "#38bdf8",
    areas: [],
    modelTier: "high",
    skillName: "hc-sound",
    budgetUsd: 0.6,
    requiredGate: "audio_check",
    allowedWritePrefixes: [
      "work/SOUND/",
      "assets/audio/",
      "assets/CREDITS.md",
      "audio/mix.py",
      "audio/mix.wav",
      "audio/mix_spec.png",
      "board/status/SOUND.md",
      "board/inbox/",
    ],
    description: "100% 真实田野/脚步录音切片、头部追踪 3D 空间混音与频谱盲审",
  },
  {
    id: "CRITIC",
    name: "对抗审片",
    title: "真照对标 · 1-10 量化验收",
    avatar: "审",
    accent: "#f43f5e",
    areas: [],
    modelTier: "high",
    skillName: "hc-critic",
    budgetUsd: 0.6,
    requiredGate: "critic_verdict",
    allowedWritePrefixes: [
      "review/",
      "stills/CRITIC/",
      "board/status/CRITIC.md",
      "board/inbox/",
    ],
    description: "真照片基准对比、1-10 量化打分、穿模/漏光/CG 感对抗拦截（只读场景）",
  },
  {
    id: "BUILDER-A",
    name: "建景 A 组",
    title: "区域建模 · SHELL + DOOR",
    avatar: "A",
    accent: "#a78bfa",
    areas: ["SHELL", "DOOR"],
    modelTier: "fast",
    skillName: "hc-zone-builder",
    budgetUsd: 0.3,
    requiredGate: "blender_check",
    allowedWritePrefixes: buildAreaWritePrefixes(["SHELL", "DOOR"]),
    description: "室内建筑主体、逐板橡木地板、防漏光墙体与可动门扇构建",
  },
  {
    id: "BUILDER-B",
    name: "建景 B 组",
    title: "区域建模 · EXTERIOR + LIVING",
    avatar: "B",
    accent: "#34d399",
    areas: ["EXTERIOR", "LIVING"],
    modelTier: "fast",
    skillName: "hc-zone-builder",
    budgetUsd: 0.3,
    requiredGate: "blender_check",
    allowedWritePrefixes: buildAreaWritePrefixes(["EXTERIOR", "LIVING"]),
    description: "外立面/露台砖石与客厅 CC0 扫描家具、地毯及做旧道具布置",
  },
  {
    id: "BUILDER-C",
    name: "建景 C 组",
    title: "区域建模 · LAWN + TREES_YARD",
    avatar: "C",
    accent: "#4ade80",
    areas: ["LAWN", "TREES_YARD"],
    modelTier: "fast",
    skillName: "hc-zone-builder",
    budgetUsd: 0.3,
    requiredGate: "blender_check",
    allowedWritePrefixes: buildAreaWritePrefixes(["LAWN", "TREES_YARD"]),
    description: "草坪起伏贴地、风场驱动实例化植被与庭院树木杂物",
  },
];

/**
 * Load crew roster from self-contained `resources/packs/blender-pov/crew.json`,
 * supporting both the full traditional film 22-agent preset (`cinema-22`)
 * and the lightweight 7-agent preset (`compact-7`).
 */
export function loadPackRoster(packId = "blender-pov", preset: CrewPresetId = "cinema-22"): BotRole[] {
  const packDir = resolvePackDir(packId);
  if (packDir) {
    const crewFile = path.join(packDir, "crew.json");
    if (fs.existsSync(crewFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(crewFile, "utf-8")) as {
          roles?: BotRole[];
          compactRoles?: BotRole[];
        };
        if (preset === "compact-7" && Array.isArray(parsed?.compactRoles) && parsed.compactRoles.length > 0) {
          return structuredClone(parsed.compactRoles);
        }
        if (Array.isArray(parsed?.roles) && parsed.roles.length > 0) {
          return structuredClone(parsed.roles);
        }
      } catch {
        // fallback cleanly
      }
    }
  }
  return structuredClone(FALLBACK_ROSTER);
}

export function getAllBuiltinRoles(packId = "blender-pov"): BotRole[] {
  const map = new Map<string, BotRole>();
  for (const r of [...loadPackRoster(packId, "cinema-22"), ...loadPackRoster(packId, "compact-7")]) {
    if (!map.has(r.id.toUpperCase())) map.set(r.id.toUpperCase(), r);
  }
  return Array.from(map.values());
}

export const DEFAULT_ROSTER: BotRole[] = loadPackRoster("blender-pov", "cinema-22");

export function createCustomBuilderRole(input: AddBuilderBotInput): BotRole {
  const cleanId = input.id.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  const areas = input.areas
    .map((a) => a.trim().toUpperCase().replace(/[^A-Z0-9_]/g, ""))
    .filter(Boolean);
  const avatar = (input.name.trim().slice(0, 2) || cleanId.slice(0, 2)).toUpperCase();
  return {
    id: cleanId,
    name: input.name.trim() || cleanId,
    title: `区域建模 · ${areas.join(" + ") || "CUSTOM"}`,
    department: "house",
    wave: 2,
    upstreamIds: ["DIRECTOR"],
    outputArtifacts: areas.map((a) => `publish/${a}.blend`),
    isAdversarialSubAgent: true,
    isCustom: true,
    avatar,
    accent: input.accent || "#d89b60",
    areas,
    modelTier: "fast",
    skillName: "hc-zone-builder",
    budgetUsd: Number((input.budgetUsd ?? 0.35).toFixed(2)),
    requiredGate: "blender_check",
    allowedWritePrefixes: buildAreaWritePrefixes(areas),
    description: input.description?.trim() || `自定义场景构建角色，负责区域：${areas.join("、")}`,
  };
}

export function loadRoleSkillPrompt(role: BotRole, projectRoot: string, packId = "blender-pov"): string {
  const packDir = resolvePackDir(packId);
  if (packDir) {
    const skillPath = path.join(packDir, "skills", role.skillName, "SKILL.md");
    if (fs.existsSync(skillPath)) {
      const content = fs.readFileSync(skillPath, "utf-8");
      return [
        `# ACTIVE HARNESS ROLE: ${role.id} (${role.name} · ${role.title})`,
        `PROJECT_ROOT: ${projectRoot || "(not selected)"}`,
        `ASSIGNED_AREAS: ${role.areas.length ? role.areas.join(", ") : "NONE"}`,
        `ALLOWED_WRITE_PREFIXES: ${role.allowedWritePrefixes.join(", ")}`,
        `BUDGET_CAP_USD: $${role.budgetUsd.toFixed(2)}`,
        `HARD_ENFORCEMENT: Write path fence, q.py command fence, and completion gates are enforced in code by @headless-cinema/harness.`,
        "",
        content,
      ].join("\n");
    }
  }
  return `You are ${role.id} (${role.title}) in project ${projectRoot}. Allowed writes: ${role.allowedWritePrefixes.join(", ")}. Never bypass tools/q.py.`;
}
