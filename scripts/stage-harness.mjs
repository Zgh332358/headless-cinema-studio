#!/usr/bin/env node
/**
 * Release helper: bundle `@headless-cinema/harness` CLI/daemon and all runtime JS
 * dependencies into a single self-contained ESM artifact inside
 * `apps/desktop/src-tauri/resources/harness/dist/cli.js` for Tauri desktop installers.
 *
 * Keeps Node.js built-ins (`node:*`, including `node:sqlite`) external so the bundled
 * Node 22+ runtime executes with zero `node_modules` directory inside the installed app.
 *
 * Usage:
 *   node scripts/stage-harness.mjs [--check]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

async function main() {
  const args = new Set(process.argv.slice(2));
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const outRoot = path.join(repoRoot, "apps", "desktop", "src-tauri", "resources", "harness");
  const outFile = path.join(outRoot, "dist", "cli.js");
  const entryFile = path.join(repoRoot, "packages", "harness", "src", "cli.ts");
  const harnessPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "packages", "harness", "package.json"), "utf-8"),
  );

  if (args.has("--check")) {
    const exists = fs.existsSync(outFile);
    const size = exists ? fs.statSync(outFile).size : 0;
    console.log(JSON.stringify({ staged: exists, path: outFile, bytes: size, version: harnessPkg.version }, null, 2));
    process.exit(exists ? 0 : 1);
  }

  const esbuild = require("esbuild");

  fs.rmSync(outRoot, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });

  const banner = [
    'import { createRequire as __hcCreateRequire } from "node:module";',
    "const require = __hcCreateRequire(import.meta.url);",
  ].join("\n");

  const optionalOtelStubPlugin = {
    name: "hc-optional-otel-stub",
    setup(build) {
      build.onResolve(
        { filter: /^@opentelemetry\/(api|exporter-trace-otlp-http|resources|sdk-trace-base)$/ },
        (args) => ({ path: args.path, namespace: "hc-otel-stub" }),
      );
      build.onLoad({ filter: /.*/, namespace: "hc-otel-stub" }, () => ({
        contents: `
          const noopSpan = {
            setAttribute() { return this; },
            setAttributes() { return this; },
            addEvent() { return this; },
            setStatus() { return this; },
            recordException() {},
            end() {},
            spanContext() { return { traceId: "", spanId: "", traceFlags: 0 }; },
          };
          export const SpanStatusCode = { UNSET: 0, OK: 1, ERROR: 2 };
          export const context = { active: () => ({}), with: (_ctx, fn) => fn() };
          export const propagation = { inject() {}, extract: (c) => c };
          export const trace = {
            getTracer: () => ({
              startSpan: () => noopSpan,
              startActiveSpan: (_name, ...args) => {
                const fn = args[args.length - 1];
                return typeof fn === "function" ? fn(noopSpan) : noopSpan;
              },
            }),
            getActiveSpan: () => undefined,
            setSpan: (c) => c,
          };
          export default { SpanStatusCode, context, propagation, trace };
        `,
        loader: "js",
      }));
    },
  };

  const result = await esbuild.build({
    entryPoints: [entryFile],
    outfile: outFile,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    minify: false,
    sourcemap: false,
    external: ["node:*"],
    plugins: [optionalOtelStubPlugin],
    banner: { js: banner },
    logLevel: "warning",
    metafile: true,
  });

  if (result.errors.length > 0) {
    throw new Error(`esbuild reported ${result.errors.length} error(s)`);
  }

  // Ensure Node always interprets dist/cli.js as ESM even outside the repository tree.
  fs.writeFileSync(
    path.join(outRoot, "package.json"),
    JSON.stringify(
      {
        name: "@headless-cinema/harness-bundled",
        version: harnessPkg.version,
        private: true,
        type: "module",
      },
      null,
      2,
    ),
    "utf-8",
  );

  const buf = fs.readFileSync(outFile);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  const sizeMb = (buf.length / (1024 * 1024)).toFixed(2);

  fs.writeFileSync(
    path.join(outRoot, "bundle-meta.json"),
    JSON.stringify(
      {
        version: harnessPkg.version,
        bytes: buf.length,
        sha256,
        stagedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf-8",
  );

  console.log(`[stage-harness] Bundled standalone hc-host v${harnessPkg.version} -> ${outFile} (${sizeMb} MB, sha256=${sha256.slice(0, 16)}...)`);
}

main().catch((err) => {
  console.error("[stage-harness] Failed:", err?.message || err);
  process.exit(1);
});
