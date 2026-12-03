import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime } from '@temporalio/worker';

/** Connects to the Temporal dev server started by global-setup.ts. */
export async function connectTestEnv(): Promise<{ env: TestWorkflowEnvironment; workflowBundle: { codePath: string } }> {
  const address = process.env.TEMPORAL_TEST_ADDRESS;
  const codePath = process.env.TEMPORAL_TEST_WORKFLOW_BUNDLE;
  if (!address || !codePath) throw new Error('Temporal test server not started: run tests through jest (globalSetup)');
  try {
    // Activity failures are expected in these tests; keep worker warnings out of the output.
    Runtime.install({
      logger: new DefaultLogger('ERROR'),
      telemetryOptions: { logging: { filter: { core: 'ERROR', other: 'ERROR' }, forward: {} } },
    });
  } catch {
    // already installed by another test file in this process
  }
  const env = await TestWorkflowEnvironment.createFromExistingServer({ address });
  return { env, workflowBundle: { codePath } };
}
