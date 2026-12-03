/**
 * Starts a local Temporal dev server (the same binary as `temporal server start-dev`) on
 * localhost:7233 with the Web UI on http://localhost:8233. The Temporal SDK downloads the
 * binary on first run, so you do not have to install the Temporal CLI or Docker.
 */
import { TestWorkflowEnvironment } from '@temporalio/testing';

async function main() {
  const port = Number(process.env.TEMPORAL_PORT ?? 7233);
  const uiPort = Number(process.env.TEMPORAL_UI_PORT ?? 8233);
  console.log('[temporal] starting dev server (first run downloads the Temporal CLI, this can take a minute)...');
  const env = await TestWorkflowEnvironment.createLocal({
    server: { ip: '127.0.0.1', port, ui: true, uiPort },
  });
  console.log(`[temporal] dev server ready on localhost:${port}, Web UI at http://localhost:${uiPort}`);

  const stop = async () => {
    console.log('[temporal] shutting down...');
    await env.teardown();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  setInterval(() => undefined, 1 << 30); // keep the process alive
}

main().catch((err) => {
  console.error('[temporal] failed to start. Is port 7233 already in use by another Temporal server?');
  console.error(err);
  process.exit(1);
});
