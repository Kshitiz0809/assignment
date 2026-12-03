import { createApp } from './api/app';
import { config } from './config';
import { TemporalHotelSearchService } from './search/service';
import { createSupplierRouter } from './suppliers/router';

const app = createApp({
  searchService: new TemporalHotelSearchService({
    address: config.temporal.address,
    namespace: config.temporal.namespace,
    taskQueue: config.temporal.taskQueue,
  }),
  allowSimulation: config.allowSimulation,
  extraRouters: [createSupplierRouter({ defaults: config.supplierDefaults })],
});

app.listen(config.port, () => {
  console.log(`[server] API          http://localhost:${config.port}/api/search-hotels`);
  console.log(`[server] Supplier A   http://localhost:${config.port}/supplierA/hotels (default: ${config.supplierDefaults.A})`);
  console.log(`[server] Supplier B   http://localhost:${config.port}/supplierB/hotels (default: ${config.supplierDefaults.B})`);
  console.log(`[server] Temporal     ${config.temporal.address} (task queue "${config.temporal.taskQueue}")`);
});
