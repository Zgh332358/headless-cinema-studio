import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CinemaHarnessRuntime, MAX_DISPATCHES_PER_REQUEST } from "../dist/index.js";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore Windows transient handle
  }
}

test("P3-2: Separate currentRunGuardrailBlocks from historical guardrailBlocks and keep dry-run testGuardrail clean", async () => {
  const tmpProj = makeTempDir("hc-guard-ux-");
  try {
    const rt = new CinemaHarnessRuntime(tmpProj, {
      persist: true,
      watchFiles: false,
      preset: "compact-7",
      subBotExecutor: async () => ({ ok: true, output: "OK" }),
    });

    // a. Dry-run interactive guardrail tests MUST NOT pollute production counters
    const pathDryRun = rt.testGuardrail("DIRECTOR", "path_violation");
    const cmdDryRun = rt.testGuardrail("DIRECTOR", "bare_blender");
    assert.equal(pathDryRun.ok, false);
    assert.equal(cmdDryRun.ok, false);

    const afterDryRun = rt.getRosterSummary().bots.find((b) => b.role.id === "DIRECTOR");
    assert.equal(afterDryRun.guardrailBlocks, 0, "Dry-run testGuardrail must not inflate historical guardrailBlocks");
    assert.equal(
      afterDryRun.currentRunGuardrailBlocks,
      0,
      "Dry-run testGuardrail must not inflate currentRunGuardrailBlocks",
    );

    // b. Genuine production guardrail hit (dispatch circuit breaker) increments BOTH counters
    for (let i = 0; i < MAX_DISPATCHES_PER_REQUEST; i++) {
      await rt.dispatchBot({ botId: "CRITIC", task: `probe ${i}`, autoRework: false });
    }
    const over = await rt.dispatchBot({ botId: "CRITIC", task: "overflow", autoRework: false });
    assert.equal(over.ok, false);
    assert.equal(over.code, "DISPATCH_LIMIT_EXCEEDED");

    const rosterAfterHit = rt.getRosterSummary().bots.find((b) => b.role.id === "DIRECTOR");
    assert.equal(rosterAfterHit.guardrailBlocks, 1);
    assert.equal(rosterAfterHit.currentRunGuardrailBlocks, 1);

    const wfAfterHit = rt.getWorkflowGraph(null).nodes.find((n) => n.id === "DIRECTOR");
    assert.equal(wfAfterHit.guardrailBlocks, 1);
    assert.equal(wfAfterHit.currentRunGuardrailBlocks, 1);

    // c. Aborting / starting a fresh run resets currentRunGuardrailBlocks to 0 while preserving historical count
    const dirState = rt.bots.get("DIRECTOR");
    dirState.status = "working";
    rt.abortBot("DIRECTOR");
    const afterReset = rt.getRosterSummary().bots.find((b) => b.role.id === "DIRECTOR");
    assert.equal(afterReset.currentRunGuardrailBlocks, 0, "New/aborted run must clear currentRunGuardrailBlocks");
    assert.equal(afterReset.guardrailBlocks, 1, "Historical guardrailBlocks audit total must remain intact");

    // d. Historical count persists in SQLite while currentRunGuardrailBlocks restarts at 0
    rt.persistNow();
    rt.dispose();

    const rt2 = new CinemaHarnessRuntime(tmpProj, { persist: true, watchFiles: false, preset: "compact-7" });
    const reloaded = rt2.getRosterSummary().bots.find((b) => b.role.id === "DIRECTOR");
    assert.equal(reloaded.guardrailBlocks, 1);
    assert.equal(reloaded.currentRunGuardrailBlocks, 0);
    rt2.dispose();
  } finally {
    rmDirSafe(tmpProj);
  }
});
