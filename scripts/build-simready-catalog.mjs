#!/usr/bin/env node
/**
 * Build a compact local offline search catalog for NVIDIA SimReady Assets
 * (`https://huggingface.co/datasets/nvidia/simready-assets`, CC-BY-4.0).
 *
 * Default mode uses only 4 paginated tree API requests (~2s total, zero 429 risk)
 * to index all ~3,285 assets into a compact ~400 KB JSON file bundled with the
 * `blender-pov` domain pack. Pass `--enrich` (ideally with `HF_TOKEN`) to also fetch
 * per-asset `root_usds.json` and `.usda` header `asset_extents` / `mass`.
 *
 * Usage:
 *   node scripts/build-simready-catalog.mjs [--from-file <dirs.json>] [--enrich] [--limit N] [--out <path>]
 */
import fs from "node:fs";
import path from "node:path";

const DOMAIN_BY_PREFIX = {
  // Kitchen / Food / Dining
  food: "kitchen",
  kitchenware: "kitchen",
  dishware: "kitchen",
  utensil: "kitchen",
  cookware: "kitchen",
  grocery: "kitchen",
  consumable: "kitchen",
  beverage: "kitchen",
  // Interior / Household / Office
  furniture: "interior",
  decor: "interior",
  lighting: "interior",
  fixture: "interior",
  cabinet: "interior",
  appliance: "interior",
  stationery: "interior",
  interiorpart: "interior",
  cleaning: "interior",
  accessory: "interior",
  toy: "interior",
  electronics: "interior",
  // Warehouse / Logistics / Factory
  warehouse: "warehouse",
  box: "warehouse",
  pallet: "warehouse",
  crate: "warehouse",
  rack: "warehouse",
  storage: "warehouse",
  container: "warehouse",
  factory: "warehouse",
  modular: "warehouse",
  // Workshop / Automotive / Tools
  handtool: "workshop",
  powertool: "workshop",
  servicetool: "workshop",
  testingtool: "workshop",
  hardware: "workshop",
  paint: "workshop",
  tape: "workshop",
  enginecomponent: "workshop",
  vehiclesupport: "workshop",
  suspension: "workshop",
  bodypart: "workshop",
  airsystem: "workshop",
  equipment: "workshop",
  // Urban / Signage
  signage: "urban",
  sign: "urban",
  // Medical / Hospital
  xray: "medical",
  medical: "medical",
  hospital: "medical",
};

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    }
  }
  return flags;
}

function splitTokens(raw) {
  return String(raw || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

const NOISE_TOKEN = /^(?:[a-z]\d{2,}|\d+|sm|usd|v\d+)$/i;

function buildHumanName(id) {
  const toks = splitTokens(id).filter((t) => !NOISE_TOKEN.test(t));
  return toks.map((t) => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase()).join(" ");
}

function tokenize(id, domain, label = "") {
  const seen = new Set();
  const out = [];
  for (const tok of [...splitTokens(id), ...splitTokens(domain), ...splitTokens(label)]) {
    const lower = tok.toLowerCase();
    if (lower.length < 2 || NOISE_TOKEN.test(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(lower);
  }
  return out;
}

function inferDomain(cat, id) {
  const catL = cat.toLowerCase();
  if (DOMAIN_BY_PREFIX[catL]) return DOMAIN_BY_PREFIX[catL];
  const low = id.toLowerCase();
  if (/(hospital|medical|clinic|xray|steril|syringe|wheelchair|ivstand)/.test(low)) return "medical";
  if (/(kitchen|plate|cup|mug|bowl|pot|pan|spoon|fork|knife|food|fruit|bottle|fridge|stove|oven)/.test(low)) return "kitchen";
  if (/(chair|table|desk|sofa|lamp|bed|shelf|cabinet|book|clock|plant|vase|frame|curtain|rug|fan|tv|monitor)/.test(low)) return "interior";
  if (/(pallet|crate|forklift|rack|warehouse|carton|box|barrel|drum|tote|bin)/.test(low)) return "warehouse";
  if (/(wrench|hammer|drill|saw|tool|engine|tire|wheel|brake|compressor|jack|pipe|valve|gear|bolt|screw)/.test(low)) return "workshop";
  if (/(street|road|sign|traffic|cone|bollard|hydrant|bench|trash|lamp|post|barrier)/.test(low)) return "urban";
  return "general";
}

function getEndpoints(explicitBase) {
  const list = [];
  if (explicitBase) list.push(explicitBase.replace(/\/+$/, ""));
  if (process.env.HF_ENDPOINT?.trim()) list.push(process.env.HF_ENDPOINT.trim().replace(/\/+$/, ""));
  list.push("https://huggingface.co", "https://hf-mirror.com");
  return Array.from(new Set(list));
}

function buildHeaders(extra = {}) {
  const h = { "User-Agent": "headless-cinema-simready-catalog/1.0", ...extra };
  if (process.env.HF_TOKEN?.trim()) {
    h.Authorization = `Bearer ${process.env.HF_TOKEN.trim()}`;
  }
  return h;
}

async function fetchWithRetry(url, init = {}, maxRetries = 4) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: buildHeaders(init.headers || {}),
        signal: AbortSignal.timeout(25000),
      });
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get("retry-after") || "0");
        const waitMs = Math.max(retryAfter * 1000, 800 * (attempt + 1) * (attempt + 1));
        await new Promise((r) => setTimeout(r, Math.min(waitMs, 15000)));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

async function listAllAssetDirs(endpoints) {
  let lastErr;
  for (const baseUrl of endpoints) {
    try {
      let url = `${baseUrl}/api/datasets/nvidia/simready-assets/tree/main?limit=1000`;
      const dirs = [];
      while (url) {
        const res = await fetchWithRetry(url);
        if (!res.ok) throw new Error(`HTTP ${res.status} listing ${url}`);
        const items = await res.json();
        for (const item of items) {
          if (item.type === "directory" && item.path && !item.path.startsWith(".")) {
            dirs.push(item.path);
          }
        }
        const link = res.headers.get("link") || "";
        const m = link.match(/<([^>]+)>;\s*rel="next"/);
        url = m ? m[1] : null;
      }
      if (dirs.length > 0) {
        console.log(`[simready-catalog] Listed ${dirs.length} dirs via ${baseUrl}`);
        return { dirs: dirs.sort(), baseUrl };
      }
    } catch (err) {
      console.warn(`[simready-catalog] Endpoint ${baseUrl} failed: ${err?.message || err}`);
      lastErr = err;
    }
  }
  throw lastErr || new Error("All Hugging Face endpoints failed");
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

async function enrichAsset(baseUrl, entry) {
  const resolveBase = `${baseUrl}/datasets/nvidia/simready-assets/resolve/main/${encodeURIComponent(entry.id)}`;
  try {
    const rRoot = await fetchWithRetry(`${resolveBase}/.metadata/com.nvidia.simready.root_usds.json`);
    if (rRoot.ok) {
      const parsed = await rRoot.json();
      if (Array.isArray(parsed?.entries) && parsed.entries.length > 0) {
        entry.usd = String(parsed.entries[0]);
      }
    }
  } catch {
    return entry;
  }

  if (entry.usd && entry.usd.toLowerCase().endsWith(".usda")) {
    try {
      const rUsd = await fetchWithRetry(`${resolveBase}/${entry.usd}`, {
        headers: { Range: "bytes=0-4095" },
      });
      if (rUsd.ok || rUsd.status === 206) {
        const buf = Buffer.from(await rUsd.arrayBuffer());
        if (!buf.subarray(0, 8).toString("latin1").startsWith("PXR-USDC")) {
          const header = buf.toString("utf-8");
          const extM = header.match(/asset_extents\s*=\s*\(\s*([^)]+)\s*\)/);
          if (extM) {
            const nums = extM[1].split(",").map((s) => Number(s.trim()));
            if (nums.length === 3 && nums.every(Number.isFinite)) entry.ext = nums.map(round3);
          }
          const catM = header.match(/string\s+category\s*=\s*"([^"]+)"/);
          if (catM) {
            entry.label = catM[1].trim();
            entry.tags = tokenize(entry.id, entry.domain, entry.label);
          }
          const massM = header.match(/double\s+mass\s*=\s*([0-9.eE+-]+)/);
          if (massM && Number.isFinite(Number(massM[1]))) entry.mass = round3(Number(massM[1]));
        }
      }
    } catch {
      // ignore optional enrichment error
    }
  }
  return entry;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const endpoints = getEndpoints(typeof flags["base-url"] === "string" ? flags["base-url"] : "");
  const enrich = Boolean(flags.enrich);
  const concurrency = Math.max(1, Math.min(24, Number(flags.concurrency || 8)));
  const limit = flags.limit ? Number(flags.limit) : 0;
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const outPath = path.resolve(
    String(flags.out || path.join(repoRoot, "resources", "packs", "blender-pov", "catalogs", "simready_catalog.json")),
  );

  let dirs;
  let activeBase = endpoints[0];
  if (typeof flags["from-file"] === "string") {
    dirs = JSON.parse(fs.readFileSync(flags["from-file"], "utf-8")).sort();
    console.log(`[simready-catalog] Loaded ${dirs.length} dirs from ${flags["from-file"]}`);
  } else {
    const listed = await listAllAssetDirs(endpoints);
    dirs = listed.dirs;
    activeBase = listed.baseUrl;
  }

  if (limit > 0 && limit < dirs.length) {
    const step = Math.max(1, Math.floor(dirs.length / limit));
    dirs = dirs.filter((_, idx) => idx % step === 0).slice(0, limit);
  }

  const assets = dirs.map((id) => {
    const cat = id.includes("_") ? id.split("_")[0] : "misc";
    const domain = inferDomain(cat, id);
    return {
      id,
      name: buildHumanName(id),
      cat,
      domain,
      tags: tokenize(id, domain),
    };
  });

  if (enrich) {
    console.log(`[simready-catalog] Enriching ${assets.length} assets via ${activeBase} (concurrency=${concurrency})...`);
    let cursor = 0;
    let done = 0;
    async function worker() {
      while (true) {
        const idx = cursor++;
        if (idx >= assets.length) return;
        await enrichAsset(activeBase, assets[idx]);
        done++;
        if (done % 200 === 0 || done === assets.length) {
          console.log(`[simready-catalog] Enriched ${done}/${assets.length}`);
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  const domainCounts = {};
  for (const a of assets) {
    domainCounts[a.domain] = (domainCounts[a.domain] || 0) + 1;
  }

  const payload = {
    schemaVersion: 1,
    dataset: "nvidia/simready-assets",
    license: "CC-BY-4.0",
    attribution: "NVIDIA SimReady Assets (CC-BY-4.0) https://huggingface.co/datasets/nvidia/simready-assets",
    generatedAt: new Date().toISOString(),
    count: assets.length,
    domains: domainCounts,
    assets,
  };

  if (flags["dry-run"]) {
    console.log(JSON.stringify({ count: assets.length, domains: domainCounts, sample: assets.slice(0, 6) }, null, 2));
    return;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const raw = JSON.stringify(payload);
  fs.writeFileSync(outPath, raw, "utf-8");
  console.log(
    `[simready-catalog] Wrote ${outPath} (${(raw.length / 1024).toFixed(1)} KB, ${assets.length} assets, domains=${JSON.stringify(domainCounts)})`,
  );
}

main().catch((err) => {
  console.error("[simready-catalog] Failed:", err?.message || err);
  process.exit(1);
});
