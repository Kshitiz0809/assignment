import { MockActivityEnvironment } from '@temporalio/testing';
import { ApplicationFailure } from '@temporalio/common';
import { DefaultLogger } from '@temporalio/worker';
import { createActivities, parseSupplierHotels, SUPPLIER_ERROR_TYPES } from '../src/activities';
import { SupplierRequest } from '../src/shared/types';
import { startSupplierServer } from './helpers';

// Activity failures are expected in these tests; keep the SDK's warnings out of the output.
const quiet = { logger: new DefaultLogger('ERROR') };
const mockEnv = (info?: object) => new MockActivityEnvironment(info as never, quiet);

const request: SupplierRequest = { supplier: 'A', city: 'Paris', checkIn: '2030-05-01', checkOut: '2030-05-03' };

describe('fetchSupplierHotels activity', () => {
  let supplier: Awaited<ReturnType<typeof startSupplierServer>>;
  let activities: ReturnType<typeof createActivities>;

  beforeAll(async () => {
    supplier = await startSupplierServer();
    activities = createActivities({ supplierBaseUrl: supplier.baseUrl, heartbeatIntervalMs: 20 });
  });
  afterAll(() => supplier.close());

  it('returns the supplier hotels', async () => {
    const hotels = await mockEnv().run(activities.fetchSupplierHotels, request);
    expect(hotels.length).toBeGreaterThan(0);
    expect(hotels[0]).toEqual({ hotelId: expect.any(String), name: expect.any(String), price: expect.any(Number) });
  });

  it('returns an empty list when the supplier has no hotels', async () => {
    const hotels = await mockEnv().run(activities.fetchSupplierHotels, { ...request, behavior: 'empty' });
    expect(hotels).toEqual([]);
  });

  it('throws a retryable failure on HTTP 5xx', async () => {
    const err = await mockEnv()
      .run(activities.fetchSupplierHotels, { ...request, behavior: 'error' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err.type).toBe(SUPPLIER_ERROR_TYPES.serverError);
    expect(err.nonRetryable).toBe(false);
  });

  it('throws a non-retryable failure on HTTP 4xx', async () => {
    const err = await mockEnv()
      .run(activities.fetchSupplierHotels, { ...request, behavior: 'nonsense' as never })
      .catch((e) => e);
    expect(err.type).toBe(SUPPLIER_ERROR_TYPES.clientError);
    expect(err.nonRetryable).toBe(true);
  });

  it('throws a retryable failure when the supplier is unreachable', async () => {
    const unreachable = createActivities({ supplierBaseUrl: 'http://127.0.0.1:1' });
    const err = await mockEnv().run(unreachable.fetchSupplierHotels, request).catch((e) => e);
    expect(err.type).toBe(SUPPLIER_ERROR_TYPES.serverError);
    expect(err.nonRetryable).toBe(false);
  });

  it('heartbeats while waiting and aborts the HTTP request when cancelled', async () => {
    const env = mockEnv();
    let heartbeats = 0;
    env.on('heartbeat', () => heartbeats++);
    const started = Date.now();
    const promise = env.run(activities.fetchSupplierHotels, { ...request, behavior: 'timeout' });
    setTimeout(() => env.cancel(), 200);
    await expect(promise).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000); // supplier would take 10s
    expect(heartbeats).toBeGreaterThan(1);
  });

  it('sends the workflow id as x-request-id so a flaky supplier can recover across retries', async () => {
    const env = mockEnv({ workflowExecution: { workflowId: 'wf-flaky-1', runId: 'run-1' } });
    const call = () => env.run(activities.fetchSupplierHotels, { ...request, behavior: 'flaky' });
    await expect(call()).rejects.toMatchObject({ type: SUPPLIER_ERROR_TYPES.serverError });
    await expect(call()).rejects.toMatchObject({ type: SUPPLIER_ERROR_TYPES.serverError });
    await expect(call()).resolves.toHaveLength(4);
  });
});

describe('parseSupplierHotels', () => {
  it('rejects payloads without a hotels array (non-retryable)', () => {
    expect(() => parseSupplierHotels({ data: [] })).toThrow(ApplicationFailure);
    try {
      parseSupplierHotels(null);
    } catch (err) {
      expect((err as ApplicationFailure).nonRetryable).toBe(true);
      expect((err as ApplicationFailure).type).toBe(SUPPLIER_ERROR_TYPES.badResponse);
    }
  });

  it('drops hotels that break the contract', () => {
    expect(
      parseSupplierHotels({
        hotels: [
          { hotelId: 'ok', name: 'Ok', price: 10 },
          { hotelId: 'no-price', name: 'X' },
          { hotelId: 'neg', name: 'X', price: -1 },
          { name: 'no id', price: 5 },
          null,
        ],
      }),
    ).toEqual([{ hotelId: 'ok', name: 'Ok', price: 10 }]);
  });
});
