import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CinemaHarnessRuntime,
  initProjectFromTemplate,
  loadSimReadyCatalog,
  searchSimReadyCatalog,
} from "../dist/index.js";

test("SimReady: bundled 3,285-asset offline catalog, search ranking, cache detection, template init, and search_simready bot tool", async () => {
  const loaded = loadSimReadyCatalog();
  assert.ok(loaded, "Expected built-in simready_catalog.json in blender-pov pack");
  assert.equal(loaded.data.dataset, "nvidia/simready-assets");
  assert.equal(loaded.data.license, "CC-BY-4.0");
  assert.ok(loaded.data.count >= 3000, `Expected >= 3000 SimReady assets, got ${loaded.data.count}`);
  for (const dom of ["kitchen", "interior", "warehouse", "workshop", "medical", "urban"]) {
    assert.ok((loaded.data.domains?.[dom] || 0) > 0, `Expected domain '${dom}' to have assets`);
  }

  // Exact/keyword offline ranking
  const fanRes = searchSimReadyCatalog({ query: "vintage fan", limit: 5 });
  assert.equal(fanRes.ok, true);
  assert.ok(fanRes.matches.length >= 1);
  assert.equal(fanRes.matches[0].id, "appliance_fan_vintage_a01");
  assert.equal(fanRes.matches[0].collectionName, "SR_appliance_fan_vintage_a01");

  // Domain filter enforcement
  const whRes = searchSimReadyCatalog({ query: "box", domain: "warehouse", limit: 10 });
  assert.equal(whRes.ok, true);
  assert.ok(whRes.matches.length >= 5);
  for (const m of whRes.matches) {
    assert.equal(m.domain, "warehouse");
  }

  // Project scaffolding seeds catalog + tools + detects offline global/project cache
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hc-simready-test-"));
  const projDir = path.join(tmpRoot, "film");
  const cacheBase = path.join(tmpRoot, "asset-cache");
  const prevCacheEnv = process.env.HC_ASSET_CACHE_DIR;

  try {
    process.env.HC_ASSET_CACHE_DIR = cacheBase;

    const init = initProjectFromTemplate(projDir, { frames: 120, fps: 24, sceneAreas: ["OFFICE", "HALLWAY"] });
    assert.equal(init.ok, true, init.error);
    assert.ok(fs.existsSync(path.join(projDir, "assets", "simready_catalog.json")), "Catalog should be seeded on init");
    assert.ok(fs.existsSync(path.join(projDir, "tools", "simready.py")), "tools/simready.py should exist");
    assert.ok(fs.existsSync(path.join(projDir, "tools", "simready_usd_to_blend.py")), "Converter script should exist");

    // Simulate a pre-cached global .blend and verify offline cache status
    const globalBlend = path.join(cacheBase, "simready", "appliance_fan_vintage_a01", "appliance_fan_vintage_a01.blend");
    fs.mkdirSync(path.dirname(globalBlend), { recursive: true });
    fs.writeFileSync(globalBlend, "BLENDER-fake-cache-payload", "utf-8");

    const cachedCheck = searchSimReadyCatalog({ query: "appliance_fan_vintage_a01", projectRoot: projDir, limit: 3 });
    assert.equal(cachedCheck.matches[0].cachedInGlobalCache, true);
    assert.equal(cachedCheck.matches[0].materializedInProject, false);

    // Verify search_simready is wired into both DIRECTOR and builder bots and runs offline
    const runtime = new CinemaHarnessRuntime(projDir, { persist: false, watchFiles: false });
    try {
      const directorTools = runtime.buildToolsForBot(runtime.bots.get("DIRECTOR"));
      const srTool = directorTools.find((t) => t.name === "search_simready");
      assert.ok(srTool, "DIRECTOR should expose search_simready tool");

      const builderBot = Array.from(runtime.bots.values()).find((b) => b.role.id !== "DIRECTOR");
      assert.ok(builderBot, "Expected at least one non-DIRECTOR builder bot");
      const builderTools = runtime.buildToolsForBot(builderBot);
      assert.ok(
        builderTools.some((t) => t.name === "search_simready"),
        "Builder bots should also expose search_simready tool",
      );

      const out = await srTool.execute("call-1", { query: "office chair", domain: "interior", limit: 5 });
      const txt = out.content[0].text;
      assert.match(txt, /NVIDIA SimReady props/i);
      assert.match(txt, /chair_office/i);
    } finally {
      runtime.dispose();
    }

    // Verify hc simready CLI command works cleanly offline
    const cliJs = path.resolve(import.meta.dirname, "..", "dist", "cli.js");
    const cliOut = execFileSync(process.execPath, [cliJs, "simready", "vintage", "fan", "--dir", projDir, "--json"], {
      encoding: "utf-8",
    });
    const parsedCli = JSON.parse(cliOut);
    assert.equal(parsedCli.ok, true);
    assert.equal(parsedCli.matches[0].id, "appliance_fan_vintage_a01");
  } finally {
    if (prevCacheEnv === undefined) delete process.env.HC_ASSET_CACHE_DIR;
    else process.env.HC_ASSET_CACHE_DIR = prevCacheEnv;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
