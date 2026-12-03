import { NativeConnection, Worker } from '@temporalio/worker';
import { createActivities } from './activities';
import { config } from './config';

async function connectWithRetry(address: string, attempts = 30): Promise<NativeConnection> {
  for (let i = 1; ; i++) {
    try {
      return await NativeConnection.connect({ address });
    } catch (err) {
      if (i >= attempts) throw err;
      console.log(`[worker] Temporal not reachable at ${address} (attempt ${i}/${attempts}), retrying in 2s...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function main() {
  const connection = await connectWithRetry(config.temporal.address);
  const worker = await Worker.create({
    connection,
    namespace: config.temporal.namespace,
    taskQueue: config.temporal.taskQueue,
    workflowsPath: require.resolve('./workflows'),
    activities: createActivities({ supplierBaseUrl: config.supplierBaseUrl }),
  });
  console.log(`[worker] polling task queue "${config.temporal.taskQueue}", suppliers at ${config.supplierBaseUrl}`);
  await worker.run();
  await connection.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
