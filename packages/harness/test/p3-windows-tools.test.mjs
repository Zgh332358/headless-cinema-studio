import assert from "node:assert/strict";
import test from "node:test";
import {
  applyTextEdit,
  extractPowerShellInnerCommand,
  wrapWindowsPowerShellCommand,
} from "../dist/index.js";

test("P3-1: applyTextEdit CRLF/LF tolerance & '$' safety + Windows PowerShell 5.1 NativeCommandError guard", async () => {
  // a. Literal replacement preserves '$' tokens without regex backreference corruption
  const rDollar = applyTextEdit("price = OLD_VAL\n", "OLD_VAL", "$& $1 $99");
  assert.equal(rDollar.ok, true);
  assert.equal(rDollar.next, "price = $& $1 $99\n");

  // b. Windows CRLF file edited with LF oldText/newText succeeds and preserves CRLF
  const crlfFile = "# Addendum\r\n- Closed concourse and ceiling\r\n- Platform lights\r\n";
  const rCrlf = applyTextEdit(
    crlfFile,
    "- Closed concourse and ceiling\n- Platform lights",
    "- Open concourse with skylight\n- Platform lights tuned",
  );
  assert.equal(rCrlf.ok, true);
  assert.equal(rCrlf.normalizedEol, true);
  assert.equal(
    rCrlf.next,
    "# Addendum\r\n- Open concourse with skylight\r\n- Platform lights tuned\r\n",
  );

  // c. Missing oldText returns actionable diagnostic with line count and closest line hint
  const rMiss = applyTextEdit(crlfFile, "- Closed concourse and missing phrase", "x");
  assert.equal(rMiss.ok, false);
  assert.equal(rMiss.error.includes("CRLF"), true);
  assert.equal(rMiss.error.includes("line 2"), true);

  // d. Explicit & implicit Windows PowerShell detection
  const explicit = extractPowerShellInnerCommand(
    'powershell -NoProfile -Command "Remove-Item -Recurse -Force stills\\greybox_seq -ErrorAction SilentlyContinue; .\\venv\\Scripts\\python.exe board\\greybox_seq.py --spp 16 --scale 50 2>&1 | Select-Object -Last 6"',
    "win32",
  );
  assert.ok(explicit);
  assert.equal(explicit.shell, "powershell.exe");
  assert.equal(explicit.inner.includes("Select-Object -Last 6"), true);

  const implicit = extractPowerShellInnerCommand("Get-ChildItem stills | Select-Object -Last 5", "win32");
  assert.ok(implicit);
  assert.equal(implicit.shell, "powershell.exe");

  // Unquoted trailing shell chain must NOT be unwrapped blindly
  assert.equal(
    extractPowerShellInnerCommand('powershell -NoProfile -Command "echo a" && echo b', "win32"),
    null,
  );

  // e. Live Windows PowerShell 5.1 verification: stderr warning + exit 0 succeeds, real errors still fail
  if (process.platform === "win32") {
    const { spawnSync } = await import("node:child_process");
    const runPs = (inner) =>
      spawnSync("powershell.exe", ["-NoProfile", "-Command", wrapWindowsPowerShellCommand(inner)], {
        encoding: "utf-8",
      });

    const warnOk = runPs(
      "node -e \"console.error('DeprecationWarning: World.use_nodes'); process.exit(0)\" 2>&1 | Select-Object -Last 5",
    );
    assert.equal(warnOk.status, 0, "Harmless native stderr warning with exit 0 must NOT fail in PowerShell");

    const realFail = runPs(
      "node -e \"console.error('Fatal crash'); process.exit(2)\" 2>&1 | Select-Object -Last 5",
    );
    assert.equal(realFail.status, 2, "Genuine native non-zero exit code must be preserved");

    const cmdletFail = runPs("Get-Item __definitely_missing_path_xyz__");
    assert.equal(cmdletFail.status, 1, "Failing PowerShell cmdlet without native call must exit 1");
  }
});
