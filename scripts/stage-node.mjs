#!/usr/bin/env node
/**
 * Release helper: download & verify an official Node.js LTS runtime into
 * `apps/desktop/src-tauri/resources/node/` for self-contained Tauri desktop bundling.
 *
 * Large Node binaries are intentionally gitignored and only staged at release build time.
 *
 * Usage:
 *   node scripts/stage-node.mjs [--version 22.14.0] [--platform win32|darwin|linux] [--arch x64|arm64] [--check] [--dry-run]
 */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_NODE_VERSION = "22.14.0";

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return flags;
}

function resolveArtifact(version, platform, arch) {
  const v = version.startsWith("v") ? version : `v${version}`;
  if (platform === "win32") {
    const a = arch === "arm64" ? "arm64" : "x64";
    return {
      versionTag: v,
      filename: `node-${v}-win-${a}.zip`,
      exeInside: `node-${v}-win-${a}/node.exe`,
      outName: "node.exe",
    };
  }
  if (platform === "darwin") {
    const a = arch === "arm64" ? "arm64" : "x64";
    return {
      versionTag: v,
      filename: `node-${v}-darwin-${a}.tar.gz`,
      exeInside: `node-${v}-darwin-${a}/bin/node`,
      outName: "node",
    };
  }
  const a = arch === "arm64" ? "arm64" : "x64";
  return {
    versionTag: v,
    filename: `node-${v}-linux-${a}.tar.xz`,
    exeInside: `node-${v}-linux-${a}/bin/node`,
    outName: "node",
  };
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

async function downloadFile(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const version = String(flags.version || DEFAULT_NODE_VERSION);
  const platform = String(flags.platform || process.platform);
  const arch = String(flags.arch || process.arch);

  const repoRoot = path.resolve(import.meta.dirname, "..");
  const outDir = path.join(repoRoot, "apps", "desktop", "src-tauri", "resources", "node");
  const artifact = resolveArtifact(version, platform, arch);
  const outBin = path.join(outDir, artifact.outName);
  const baseUrl = `https://nodejs.org/dist/${artifact.versionTag}`;
  const archiveUrl = `${baseUrl}/${artifact.filename}`;
  const shasumUrl = `${baseUrl}/SHASUMS256.txt`;

  if (flags.check) {
    const exists = fs.existsSync(outBin);
    console.log(JSON.stringify({ staged: exists, path: outBin, version: artifact.versionTag, platform, arch }, null, 2));
    process.exit(exists ? 0 : 1);
  }

  if (flags["dry-run"]) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          version: artifact.versionTag,
          archiveUrl,
          shasumUrl,
          targetBin: outBin,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`[stage-node] Fetching official SHASUMS256.txt from ${shasumUrl}...`);
  const shasums = await fetchText(shasumUrl);
  const expectedLine = shasums
    .split(/\r?\n/)
    .find((line) => line.trim().endsWith(` ${artifact.filename}`));
  if (!expectedLine) {
    throw new Error(`Checksum entry not found for ${artifact.filename} in SHASUMS256.txt`);
  }
  const expectedSha = expectedLine.trim().split(/\s+/)[0].toLowerCase();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-stage-node-"));
  const archivePath = path.join(tmpDir, artifact.filename);
  try {
    console.log(`[stage-node] Downloading ${archiveUrl}...`);
    const buf = await downloadFile(archiveUrl, archivePath);
    const actualSha = crypto.createHash("sha256").update(buf).digest("hex").toLowerCase();
    if (actualSha !== expectedSha) {
      throw new Error(`SHA-256 mismatch! expected=${expectedSha} actual=${actualSha}`);
    }
    console.log(`[stage-node] SHA-256 verified (${actualSha.slice(0, 16)}...)`);

    fs.mkdirSync(outDir, { recursive: true });
    if (artifact.filename.endsWith(".zip")) {
      const extractDir = path.join(tmpDir, "unzipped");
      fs.mkdirSync(extractDir, { recursive: true });
      try {
        // Windows 10/11/Server ships bsdtar (`tar.exe`), which extracts zip cleanly without PowerShell Expand-Archive quirks.
        execFileSync("tar", ["-xf", archivePath, "-C", extractDir, artifact.exeInside], { stdio: "inherit" });
      } catch {
        execFileSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${extractDir}' -Force`,
          ],
          { stdio: "inherit" },
        );
      }
      const srcExe = path.join(extractDir, ...artifact.exeInside.split("/"));
      if (!fs.existsSync(srcExe)) {
        throw new Error(`Extracted Node executable missing at ${srcExe}`);
      }
      fs.copyFileSync(srcExe, outBin);
    } else {
      const extractDir = path.join(tmpDir, "untar");
      fs.mkdirSync(extractDir, { recursive: true });
      execFileSync("tar", ["-xf", archivePath, "-C", extractDir, artifact.exeInside], { stdio: "inherit" });
      const srcBin = path.join(extractDir, ...artifact.exeInside.split("/"));
      fs.copyFileSync(srcBin, outBin);
      fs.chmodSync(outBin, 0o755);
    }

    fs.writeFileSync(
      path.join(outDir, "node-version.json"),
      JSON.stringify({ version: artifact.versionTag, platform, arch, sha256: actualSha, stagedAt: new Date().toISOString() }, null, 2),
      "utf-8",
    );
    console.log(`[stage-node] Staged Node runtime -> ${outBin}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[stage-node] Failed:", err.message || err);
  process.exit(1);
});
