import path from "node:path";
import { EXIT_CODE_EXISTING_HOST, startHarnessDaemon } from "@headless-cinema/harness";

const port = Number(process.env.HC_PORT || process.env.PORT || 3777);
const webDir = path.resolve(import.meta.dirname, "..", "web");
const auth = process.env.HC_NO_AUTH !== "1";

const started = await startHarnessDaemon({
  port,
  webDir,
  auth,
});

if (started.status === "existing") {
  console.log(
    `[server] Healthy hc-host already running at http://${started.record.host}:${started.record.port} (pid ${started.record.pid}).`,
  );
  process.exit(EXIT_CODE_EXISTING_HOST);
}

const shutdown = () => {
  started.close().finally(() => process.exit(0));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
