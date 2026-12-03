/**
 * End-to-end: HTTP API → Temporal workflow → real activities → mock supplier HTTP endpoints.
 * Nothing is stubbed except time (the mock suppliers use short delays).
 */
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { createActivities } from '../src/activities';
import { createApp } from '../src/api/app';
import { TemporalHotelSearchService, workflowIdFor } from '../src/search/service';
import { supplierHotels } from '../src/suppliers/catalog';
import { SEARCH, startSupplierServer, waitFor } from './helpers';
import { connectTestEnv } from './temporal-env';

let env: TestWorkflowEnvironment;
let worker: Worker;
let workerRun: Promise<void>;
let suppliers: Awaited<ReturnType<typeof startSupplierServer>>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  const connected = await connectTestEnv();
  env = connected.env;
  suppliers = await startSupplierServer();
  const taskQueue = `e2e-${randomUUID()}`;
  worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workflowBundle: connected.workflowBundle,
    activities: createActivities({ supplierBaseUrl: suppliers.baseUrl, heartbeatIntervalMs: 200 }),
  });
  workerRun = worker.run();
  app = createApp({
    searchService: new TemporalHotelSearchService({ client: env.client, taskQueue }),
    allowSimulation: true,
  });
});

afterAll(async () => {
  worker?.shutdown();
  await workerRun;
  await suppliers?.close();
  await env?.teardown();
});

const search = (body: object) => request(app).post('/api/search-hotels').send({ ...SEARCH, ...body });

describe('e2e: POST /api/search-hotels', () => {
  it('returns the cheapest hotel across both suppliers', async () => {
    const res = await search({}).expect(200);
    const all = [
      ...supplierHotels('A', SEARCH.city, SEARCH.checkIn, SEARCH.checkOut).map((h) => ({ ...h, supplier: 'A' })),
      ...supplierHotels('B', SEARCH.city, SEARCH.checkIn, SEARCH.checkOut).map((h) => ({ ...h, supplier: 'B' })),
    ];
    const cheapest = all.reduce((best, h) => (h.price < best.price ? h : best));
    expect(res.body.status).toBe('found');
    expect(res.body.bestOffer).toEqual(cheapest);
    expect(res.body.suppliers.map((s: { status: string }) => s.status)).toEqual(['ok', 'ok']);
  });

  it('uses Supplier B when Supplier A returns HTTP 500', async () => {
    const res = await search({ simulate: { A: 'error' } }).expect(200);
    expect(res.body.bestOffer.supplier).toBe('B');
    expect(res.body.suppliers[0]).toMatchObject({ supplier: 'A', status: 'error', error: expect.stringMatching(/HTTP 500/) });
  });

  it('recovers from a supplier that fails twice before succeeding', async () => {
    const res = await search({ simulate: { A: 'flaky', B: 'error' } }).expect(200);
    expect(res.body.bestOffer.supplier).toBe('A');
    expect(res.body.suppliers[0].status).toBe('ok');
  });

  it('returns 502 when both suppliers fail', async () => {
    const res = await search({ simulate: { A: 'error', B: 'error' } }).expect(502);
    expect(res.body.error.code).toBe('ALL_SUPPLIERS_FAILED');
    expect(res.body.error.details).toHaveLength(2);
  });

  it('returns "No hotels found" when both suppliers are empty', async () => {
    const res = await search({ simulate: { A: 'empty', B: 'empty' } }).expect(200);
    expect(res.body).toMatchObject({ status: 'no_results', message: 'No hotels found' });
  });

  it('returns "No hotels found" for a city no supplier covers', async () => {
    const res = await search({ city: 'Atlantis' }).expect(200);
    expect(res.body.status).toBe('no_results');
  });

  it('skips a supplier that takes longer than 5s', async () => {
    const started = Date.now();
    const res = await search({ simulate: { A: 'timeout' } }).expect(200);
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(res.body.bestOffer.supplier).toBe('B');
    expect(res.body.suppliers[0]).toMatchObject({ supplier: 'A', status: 'timeout' });
  });

  it('cancels a running search via the cancel endpoint', async () => {
    const searchId = `e2e-cancel-${randomUUID()}`;
    const pending = search({ searchId, simulate: { A: 'timeout', B: 'timeout' } }).then((r) => r);

    const handle = env.client.workflow.getHandle(workflowIdFor(searchId));
    let running = false;
    await waitFor(
      () => {
        handle.describe().then((d) => (running = d.status.name === 'RUNNING'), () => undefined);
        return running;
      },
      10_000,
      'workflow to start',
    );

    await request(app).post(`/api/search-hotels/${searchId}/cancel`).expect(202);
    const res = await pending;
    expect(res.status).toBe(499);
    expect(res.body.error.code).toBe('CANCELLED');
    expect((await handle.describe()).status.name).toBe('CANCELLED');

    // Cancelling again: nothing is running any more.
    await request(app).post(`/api/search-hotels/${searchId}/cancel`).expect(404);
  });
});
