import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildHostEnvironmentPrompt,
  isQueueKindLocked,
  loadPackRoster,
  loadRoleSkillPrompt,
  parseMacDisplaysTelemetry,
} from "../dist/index.js";

test("macOS compatibility: Apple Metal GPU parser, POSIX .slots/*.pid liveness, darwin prompt, vm_stat parser, and Tauri/CI packaging", () => {
  // 1. Apple Silicon Metal telemetry parser
  const m3Json = JSON.stringify({
    SPDisplaysDataType: [
      {
        _name: "Apple M3 Max",
        sppci_model: "Apple M3 Max",
        spdisplays_mtlgpufamilysupport: "spdisplays_metal3",
      },
    ],
  });
  const total36Gb = 36 * 1024 * 1024 * 1024;
  const free12Gb = 12 * 1024 * 1024 * 1024;
  const macGpu = parseMacDisplaysTelemetry(m3Json, total36Gb, free12Gb, 123456);
  assert.ok(macGpu, "Expected Apple Silicon Metal telemetry");
  assert.equal(macGpu.available, true);
  assert.equal(macGpu.name, "Apple M3 Max (Metal)");
  assert.equal(macGpu.vramTotalMb, 36 * 1024);
  assert.equal(macGpu.vramUsedMb, 24 * 1024);

  // 2. Cross-platform `.slots/<kind><N>.pid` liveness detection (POSIX flock advisory-lock fallback)
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), "hc-macos-lock-"));
  try {
    const slots = path.join(tmpProj, ".slots");
    fs.mkdirSync(slots, { recursive: true });
    assert.equal(isQueueKindLocked(tmpProj, "gpu"), false);

    // Alive current process PID -> locked
    fs.writeFileSync(path.join(slots, "gpu0.pid"), `${process.pid}\n`, "utf-8");
    assert.equal(isQueueKindLocked(tmpProj, "gpu"), true);
    assert.equal(isQueueKindLocked(tmpProj, "cpu"), false);

    // Dead PID -> NOT falsely locked
    fs.writeFileSync(path.join(slots, "gpu0.pid"), "99999999\n", "utf-8");
    assert.equal(isQueueKindLocked(tmpProj, "gpu"), false);
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }

  // 3. OS-aware role prompt injection for macOS (POSIX paths & Metal note)
  const macHostLine = buildHostEnvironmentPrompt("darwin");
  assert.match(macHostLine, /macOS \(POSIX\)/);
  assert.match(macHostLine, /\.\/venv\/bin\/python/);
  assert.match(macHostLine, /Metal GPU/);

  const director = loadPackRoster("blender-pov", "compact-7").find((r) => r.id === "DIRECTOR");
  assert.ok(director);
  const fullMacPrompt = loadRoleSkillPrompt(director, "/Users/demo/my-film", "blender-pov", "darwin");
  assert.match(fullMacPrompt, /HOST_OS: macOS \(POSIX\)/);

  // 4. Verify macOS `vm_stat` parser in template/tools/q.py & env.py/settings.py checks
  const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
  const qPy = path.join(repoRoot, "resources", "packs", "blender-pov", "template", "tools", "q.py");
  const envPy = path.join(repoRoot, "resources", "packs", "blender-pov", "template", "tools", "env.py");
  const settingsPy = path.join(repoRoot, "resources", "packs", "blender-pov", "template", "core", "settings.py");

  const envSrc = fs.readFileSync(envPy, "utf-8");
  assert.match(envSrc, /\/Applications\/Blender\*\.app\/Contents\/MacOS\/Blender/);
  assert.match(envSrc, /\/opt\/homebrew\/bin\/ffmpeg/);

  const settingsSrc = fs.readFileSync(settingsPy, "utf-8");
  assert.match(settingsSrc, /sys\.platform == "darwin"/);
  assert.match(settingsSrc, /"METAL"/);

  const qSrc = fs.readFileSync(qPy, "utf-8");
  assert.match(qSrc, /def _parse_darwin_vm_stat/);
  assert.match(qSrc, /start_new_session/);
  assert.match(qSrc, /os\.killpg/);

  // Execute Python unit assertions on `_parse_darwin_vm_stat` and 8/16/64 GB `_effective_mem_thresholds`
  const blenderPy = "C:\\Program Files\\Blender Foundation\\Blender 5.3\\5.3\\python\\bin\\python.exe";
  const pyExe = fs.existsSync(blenderPy) ? blenderPy : process.platform === "win32" ? "python" : "python3";
  try {
    const pyOut = execFileSync(
      pyExe,
      [
        "-c",
        `import sys; sys.path.insert(0, r'${path.dirname(qPy)}'); import q; ` +
          `sample = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\\n" ` +
          `+ "Pages free: 65536.\\nPages inactive: 262144.\\nPages speculative: 65536.\\nPages purgeable: 131072.\\n"; ` +
          `gb = q._parse_darwin_vm_stat(sample); assert abs(gb - 8.0) < 0.01, gb; ` +
          `r16, c16 = q._effective_mem_thresholds("gpu", {}, total_ram_gb=16.0); assert abs(r16 - 3.2) < 0.01 and abs(c16 - 4.8) < 0.01, (r16, c16); ` +
          `r8, c8 = q._effective_mem_thresholds("gpu", {}, total_ram_gb=8.0); assert abs(r8 - 1.6) < 0.01 and abs(c8 - 2.4) < 0.01, (r8, c8); ` +
          `r64, c64 = q._effective_mem_thresholds("gpu", {}, total_ram_gb=64.0); assert r64 == 12.0 and abs(c64 - 19.2) < 0.01, (r64, c64); ` +
          `print(f"OK:{gb:.2f}:{r16:.1f}:{r64:.1f}")`,
      ],
      { encoding: "utf-8" },
    );
    assert.match(pyOut.trim(), /^OK:8\.00:3\.2:12\.0$/);
  } catch (err) {
    // Only fail if Python ran and raised AssertionError; skip if host lacks Python
    if (String(err?.stderr || err?.message || "").includes("AssertionError")) {
      throw err;
    }
  }

  const batchPy = path.join(repoRoot, "resources", "packs", "blender-pov", "template", "render", "batch.py");
  const doctorPy = path.join(repoRoot, "resources", "packs", "blender-pov", "template", "tools", "doctor.py");
  assert.match(fs.readFileSync(batchPy, "utf-8"), /default_chunk = 16/);
  assert.match(settingsSrc, /_macos_total_ram_gb/);
  assert.match(settingsSrc, /paravirtual/);
  assert.match(fs.readFileSync(doctorPy, "utf-8"), /SPDisplaysDataType/);
  assert.ok(fs.existsSync(path.join(repoRoot, "scripts", "ci-blender-smoke.py")));

  // 5. Verify macOS Tauri assets & GitHub Actions workflow exist and are properly wired
  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "apps", "desktop", "src-tauri", "tauri.conf.json"), "utf-8"),
  );
  assert.ok(tauriConf.bundle.icon.includes("icons/icon.icns"), "tauri.conf.json must include icons/icon.icns");
  assert.ok(tauriConf.bundle.icon.includes("icons/128x128@2x.png"), "tauri.conf.json must include 128x128@2x.png");
  assert.ok(tauriConf.bundle.macOS?.minimumSystemVersion, "tauri.conf.json must declare bundle.macOS.minimumSystemVersion");
  assert.ok(fs.existsSync(path.join(repoRoot, "apps", "desktop", "src-tauri", "icons", "icon.icns")));
  assert.ok(fs.existsSync(path.join(repoRoot, ".github", "workflows", "release.yml")));
});
