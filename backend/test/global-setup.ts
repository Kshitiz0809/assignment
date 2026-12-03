/**
 * Runs once, outside Jest's module sandbox:
 *  - starts one local Temporal dev server shared by all test files
 *  - bundles the workflow code (webpack's dynamic imports do not work inside Jest's VM)
 * Test files read TEMPORAL_TEST_ADDRESS / TEMPORAL_TEST_WORKFLOW_BUNDLE.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, DefaultLogger } from '@temporalio/worker';

export default async function globalSetup() {
  const env = await TestWorkflowEnvironment.createLocal({
    server: { log: { format: 'pretty', level: 'error' } },
  });
  const bundle = await bundleWorkflowCode({
    workflowsPath: require.resolve('../src/workflows'),
    logger: new DefaultLogger('ERROR'),
  });
  const codePath = join(mkdtempSync(join(tmpdir(), 'hotel-search-wf-')), 'workflow-bundle.js');
  writeFileSync(codePath, bundle.code);

  process.env.TEMPORAL_TEST_ADDRESS = env.address;
  process.env.TEMPORAL_TEST_WORKFLOW_BUNDLE = codePath;
  (globalThis as Record<string, unknown>).__TEMPORAL_TEST_ENV__ = env;
}
