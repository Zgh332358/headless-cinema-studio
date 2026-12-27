import fs from "node:fs";
import path from "node:path";
import { getHomeStateDir, resolvePackDir } from "./host.js";

export interface SimReadyAssetEntry {
  id: string;
  name: string;
  cat: string;
  domain: string;
  tags: string[];
  label?: string;
  ext?: [number, number, number];
  mass?: number;
  usd?: string;
}

export interface SimReadyCatalogFile {
  schemaVersion: number;
  dataset: string;
  license: string;
  attribution: string;
  generatedAt: string;
  count: number;
  domains?: Record<string, number>;
  assets: SimReadyAssetEntry[];
}

export interface SimReadySearchMatch extends SimReadyAssetEntry {
  cachedInGlobalCache: boolean;
  materializedInProject: boolean;
  projectBlendRel: string;
  collectionName: string;
}

export interface SimReadySearchResult {
  ok: boolean;
  catalogPath: string | null;
  totalAssets: number;
  domains: Record<string, number>;
  matches: SimReadySearchMatch[];
  error?: string;
}

let cachedCatalogPath: string | null = null;
let cachedCatalogMtimeMs = 0;
let cachedCatalogData: SimReadyCatalogFile | null = null;

export function getSimReadyGlobalCacheRoot(): string {
  const explicit = process.env.HC_ASSET_CACHE_DIR?.trim();
  if (explicit) return path.join(path.resolve(explicit), "simready");
  return path.join(getHomeStateDir(), "asset-cache", "simready");
}

export function resolveSimReadyCatalogPath(projectRoot?: string): string | null {
  const candidates: string[] = [];
  const envPath = process.env.HC_SIMREADY_CATALOG?.trim();
  if (envPath) candidates.push(path.resolve(envPath));
  if (projectRoot) {
    candidates.push(path.join(projectRoot, "assets", "simready_catalog.json"));
  }
  const packDir = resolvePackDir("blender-pov");
  if (packDir) {
    candidates.push(path.join(packDir, "catalogs", "simready_catalog.json"));
  }
  candidates.push(path.join(getSimReadyGlobalCacheRoot(), "simready_catalog.json"));

  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return c;
    }
  }
  return null;
}

export function loadSimReadyCatalog(projectRoot?: string): { path: string; data: SimReadyCatalogFile } | null {
  const catPath = resolveSimReadyCatalogPath(projectRoot);
  if (!catPath) return null;
  const stat = fs.statSync(catPath);
  if (cachedCatalogData && cachedCatalogPath === catPath && cachedCatalogMtimeMs === stat.mtimeMs) {
    return { path: catPath, data: cachedCatalogData };
  }
  const parsed = JSON.parse(fs.readFileSync(catPath, "utf-8")) as SimReadyCatalogFile;
  cachedCatalogPath = catPath;
  cachedCatalogMtimeMs = stat.mtimeMs;
  cachedCatalogData = parsed;
  return { path: catPath, data: parsed };
}

export function searchSimReadyCatalog(options: {
  query?: string;
  category?: string;
  domain?: string;
  limit?: number;
  projectRoot?: string;
}): SimReadySearchResult {
  const loaded = loadSimReadyCatalog(options.projectRoot);
  if (!loaded) {
    return {
      ok: false,
      catalogPath: null,
      totalAssets: 0,
      domains: {},
      matches: [],
      error: "Local SimReady catalog (`simready_catalog.json`) not found.",
    };
  }

  const { data } = loaded;
  const terms = String(options.query || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  const catFilter = String(options.category || "").trim().toLowerCase();
  const domainFilter = String(options.domain || "").trim().toLowerCase();
  const limit = Math.max(1, Math.min(50, Number(options.limit || 15)));

  const scored: { score: number; item: SimReadyAssetEntry }[] = [];
  for (const item of data.assets || []) {
    if (catFilter && item.cat.toLowerCase() !== catFilter) continue;
    if (domainFilter && item.domain.toLowerCase() !== domainFilter) continue;

    const idL = item.id.toLowerCase();
    const nameL = (item.name || "").toLowerCase();
    const labelL = (item.label || "").toLowerCase();
    const tagsL = (item.tags || []).map((t) => t.toLowerCase());
    const hay = `${idL} ${nameL} ${labelL} ${item.domain.toLowerCase()} ${tagsL.join(" ")}`;

    if (terms.length === 0) {
      scored.push({ score: 1, item });
      continue;
    }
    if (!terms.every((t) => hay.includes(t))) continue;

    let score = 10;
    if (idL === terms.join("_") || terms.includes(idL)) score += 100;
    for (const t of terms) {
      if (tagsL.includes(t)) score += 15;
      if (labelL.includes(t)) score += 12;
      if (item.cat.toLowerCase() === t) score += 8;
    }
    if (item.ext) score += 2;
    scored.push({ score, item });
  }

  scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  const globalCacheRoot = getSimReadyGlobalCacheRoot();

  const matches: SimReadySearchMatch[] = scored.slice(0, limit).map(({ item }) => {
    const blendName = `${item.id}.blend`;
    const cachedInGlobalCache = fs.existsSync(path.join(globalCacheRoot, item.id, blendName));
    const projectBlendRel = `assets/simready/${item.id}/${blendName}`;
    const materializedInProject = Boolean(
      options.projectRoot && fs.existsSync(path.join(options.projectRoot, "assets", "simready", item.id, blendName)),
    );
    return {
      ...item,
      cachedInGlobalCache,
      materializedInProject,
      projectBlendRel,
      collectionName: `SR_${item.id}`,
    };
  });

  return {
    ok: true,
    catalogPath: loaded.path,
    totalAssets: data.count || (data.assets?.length ?? 0),
    domains: data.domains || {},
    matches,
  };
}
