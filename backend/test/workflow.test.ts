/**
 * Workflow tests: the real workflow runs on a local Temporal dev server; supplier activities
 * are replaced by stubs so every scenario from the brief can be reproduced exactly.
 */
import { randomUUID } from 'node:crypto';
import { Context } from '@temporalio/activity';
import { WorkflowFailedError } from '@temporalio/client';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { SUPPLIER_ERROR_TYPES } from '../src/activities';
import { ERROR_TYPES, Hotel, SearchInput, SearchResult, SupplierName, SupplierRequest } from '../src/shared/types';
import { searchHotelsWorkflow } from '../src/workflows';
import { hotel, SEARCH, waitFor } from './helpers';
import { connectTestEnv } from './temporal-env';

type SupplierStub = (req: SupplierRequest) => Promise<Hotel[]>;

let env: TestWorkflowEnvironment;
let workflowBundle: { codePath: string };

beforeAll(async () => {
  ({ env, workflowBundle } = await connectTestEnv());
});

afterAll(async () => {
  await env?.teardown();
});

// ---- stub behaviours --------------------------------------------------------------------------

const returns = (hotels: Hotel[]): SupplierStub => async () => hotels;

const fails = (message = 'HTTP 500'): SupplierStub => async () => {
  throw ApplicationFailure.retryable(message, SUPPLIER_ERROR_TYPES.serverError);
};

/** Fails `times` times, then returns `hotels`. */
const failsThenReturns = (times: number, hotels: Hotel[]): SupplierStub => async () => {
  if (Context.current().info.attempt <= times) {
    throw ApplicationFailure.retryable(`HTTP 500 (attempt ${Context.current().info.attempt})`, SUPPLIER_ERROR_TYPES.serverError);
  }
  return hotels;
};

interface SlowProbe {
  started: boolean;
  cancelledWith?: string;
}

/** Takes `ms` to respond, heartbeating like the real activity, and records whether it was cancelled. */
const slow = (ms: number, hotels: Hotel[], probe: SlowProbe = { started: false }): SupplierStub => async () => {
  const ctx = Context.current();
  probe.started = true;
  const heartbeat = setInterval(() => ctx.heartbeat(), 200);
  try {
    await ctx.sleep(ms); // rejects with CancelledFailure as soon as the activity is cancelled
    return hotels;
  } catch (err) {
    probe.cancelledWith = err instanceof CancelledFailure ? err.message : String(err);
    throw err;
  } finally {
    clearInterval(heartbeat);
  }
};

/**
 * The workflow cancels with the default TRY_CANCEL, so it moves on without waiting for the activity
 * to confirm. The activity learns of the cancellation on its next heartbeat: CANCELLED if the
 * workflow is still running, NOT_FOUND if the workflow already finished. Either way it was stopped by
 * the server, not by our worker shutting down (WORKER_SHUTDOWN) or by running to completion.
 */
function expectCancelledByWorkflow(probe: SlowProbe) {
  expect(['CANCELLED', 'NOT_FOUND']).toContain(probe.cancelledWith);
}

// ---- harness ---------------------------------------------------------------------------------

interface Harness {
  calls: Record<SupplierName, number>;
  requests: SupplierRequest[];
  /** Starts the workflow, runs a worker until `body` resolves, returns its value. */
  run<T>(body: (start: (input?: SearchInput) => ReturnType<typeof startSearch>) => Promise<T>): Promise<T>;
}

let taskQueue = '';
function startSearch(input: SearchInput = SEARCH) {
  return env.client.workflow.start(searchHotelsWorkflow, {
    taskQueue,
    workflowId: `test-search-${randomUUID()}`,
    args: [input],
  });
}

function harness(stubs: Record<SupplierName, SupplierStub>): Harness {
  const calls = { A: 0, B: 0 };
  const requests: SupplierRequest[] = [];
  return {
    calls,
    requests,
    async run(body) {
      taskQueue = `test-${randomUUID()}`;
      const worker = await Worker.create({
        connection: env.nativeConnection,
        taskQueue,
        workflowBundle,
        activities: {
          fetchSupplierHotels: async (req: SupplierRequest) => {
            calls[req.supplier]++;
            requests.push(req);
            return stubs[req.supplier](req);
          },
        },
      });
      return worker.runUntil(body(startSearch));
    },
  };
}

async function search(stubs: Record<SupplierName, SupplierStub>) {
  const h = harness(stubs);
  const result = await h.run(async (start) => (await start()).result());
  return { result, calls: h.calls, requests: h.requests };
}

async function searchError(stubs: Record<SupplierName, SupplierStub>, input?: SearchInput) {
  const h = harness(stubs);
  const error = await h.run(async (start) => {
    const handle = await start(input);
    return handle.result().then(
      (r) => {
        throw new Error(`expected failure, got ${JSON.stringify(r)}`);
      },
      (e: unknown) => e,
    );
  });
  return { error: error as WorkflowFailedError, calls: h.calls };
}

const found = (result: SearchResult) => {
  if (result.status !== 'found') throw new Error(`expected found, got ${JSON.stringify(result)}`);
  return result;
};

// ---- basic scenarios ---------------------------------------------------------------------------

describe('searchHotelsWorkflow: basic scenarios', () => {
  it('Supplier A cheaper → returns A’s result', async () => {
    const { result } = await search({ A: returns([hotel('h1', 90), hotel('h2', 140)]), B: returns([hotel('h1', 110)]) });
    expect(found(result).bestOffer).toEqual({ hotelId: 'h1', name: 'Hotel h1', price: 90, supplier: 'A' });
    expect(result.suppliers).toEqual([
      { supplier: 'A', status: 'ok', hotelCount: 2 },
      { supplier: 'B', status: 'ok', hotelCount: 1 },
    ]);
  });

  it('Supplier B cheaper → returns B’s result', async () => {
    const { result } = await search({ A: returns([hotel('h1', 150)]), B: returns([hotel('h1', 120), hotel('h3', 101)]) });
    expect(found(result).bestOffer).toEqual({ hotelId: 'h3', name: 'Hotel h3', price: 101, supplier: 'B' });
  });

  it('Both return the same rate → picks Supplier A deterministically', async () => {
    for (let i = 0; i < 3; i++) {
      const { result } = await search({ A: returns([hotel('h1', 100)]), B: returns([hotel('h1', 100)]) });
      expect(found(result).bestOffer.supplier).toBe('A');
    }
  });

  it('Supplier A fails, B succeeds → returns B’s result', async () => {
    const { result, calls } = await search({ A: fails(), B: returns([hotel('h1', 130)]) });
    expect(found(result).bestOffer).toMatchObject({ supplier: 'B', price: 130 });
    expect(result.suppliers[0]).toEqual({ supplier: 'A', status: 'error', hotelCount: 0, error: 'HTTP 500' });
    expect(calls.A).toBe(3); // retried up to the retry policy's maximumAttempts
  });

  it('Supplier B fails, A succeeds → returns A’s result', async () => {
    const { result } = await search({ A: returns([hotel('h1', 130)]), B: fails() });
    expect(found(result).bestOffer.supplier).toBe('A');
  });

  it('Both fail → returns an error (AllSuppliersFailed)', async () => {
    const { error } = await searchError({ A: fails('A down'), B: fails('B down') });
    expect(error).toBeInstanceOf(WorkflowFailedError);
    const cause = error.cause as ApplicationFailure;
    expect(cause).toBeInstanceOf(ApplicationFailure);
    expect(cause.type).toBe(ERROR_TYPES.allSuppliersFailed);
    expect(cause.details?.[0]).toEqual([
      { supplier: 'A', status: 'error', hotelCount: 0, error: 'A down' },
      { supplier: 'B', status: 'error', hotelCount: 0, error: 'B down' },
    ]);
  });

  it('One returns empty → uses the available result', async () => {
    const r1 = await search({ A: returns([]), B: returns([hotel('h1', 200)]) });
    expect(found(r1.result).bestOffer.supplier).toBe('B');
    expect(r1.result.suppliers[0]).toEqual({ supplier: 'A', status: 'empty', hotelCount: 0 });

    const r2 = await search({ A: returns([hotel('h1', 200)]), B: returns([]) });
    expect(found(r2.result).bestOffer.supplier).toBe('A');
  });

  it('Both return empty → "No hotels found"', async () => {
    const { result } = await search({ A: returns([]), B: returns([]) });
    expect(result).toEqual({
      status: 'no_results',
      message: 'No hotels found',
      suppliers: [
        { supplier: 'A', status: 'empty', hotelCount: 0 },
        { supplier: 'B', status: 'empty', hotelCount: 0 },
      ],
    });
  });

  it('One empty, the other failed → "No hotels found" (a supplier did answer)', async () => {
    const { result } = await search({ A: returns([]), B: fails() });
    expect(result.status).toBe('no_results');
  });
});

// ---- advanced scenarios -----------------------------------------------------------------------

describe('searchHotelsWorkflow: advanced scenarios', () => {
  it('One supplier takes >5s → its activity is cancelled and the other result is used', async () => {
    const probe: SlowProbe = { started: false };
    const h = harness({ A: slow(30_000, [hotel('h1', 1)], probe), B: returns([hotel('h1', 180)]) });
    const startedAt = Date.now();
    const { result, elapsed } = await h.run(async (start) => {
      const r = await (await start()).result();
      const elapsed = Date.now() - startedAt;
      await waitFor(() => probe.cancelledWith !== undefined, 10_000, 'slow activity to be cancelled');
      return { result: r, elapsed };
    });

    expect(found(result).bestOffer).toMatchObject({ supplier: 'B', price: 180 });
    expect(result.suppliers[0]).toEqual({ supplier: 'A', status: 'timeout', hotelCount: 0, error: 'No response within 5s' });
    expect(elapsed).toBeGreaterThanOrEqual(4_900);
    expect(elapsed).toBeLessThan(9_000); // did not wait for the 30s supplier
    expectCancelledByWorkflow(probe);
  });

  it('Both suppliers take >5s → returns an error', async () => {
    const { error } = await searchError({ A: slow(30_000, []), B: slow(30_000, []) });
    const cause = error.cause as ApplicationFailure;
    expect(cause.type).toBe(ERROR_TYPES.allSuppliersFailed);
    expect((cause.details?.[0] as Array<{ status: string }>).map((s) => s.status)).toEqual(['timeout', 'timeout']);
  });

  it('A slow-but-within-budget supplier (3s) is still compared', async () => {
    const { result } = await search({ A: slow(3_000, [hotel('h1', 50)]), B: returns([hotel('h1', 60)]) });
    expect(found(result).bestOffer).toMatchObject({ supplier: 'A', price: 50 });
  });

  it('Supplier A fails 2x before success → still succeeds within the retry policy', async () => {
    const { result, calls } = await search({ A: failsThenReturns(2, [hotel('h1', 70)]), B: returns([hotel('h1', 90)]) });
    expect(calls.A).toBe(3);
    expect(found(result).bestOffer).toMatchObject({ supplier: 'A', price: 70 });
    expect(result.suppliers[0]).toEqual({ supplier: 'A', status: 'ok', hotelCount: 1 });
  });

  it('Supplier A fails 3x → retry policy exhausted, B is used', async () => {
    const { result, calls } = await search({ A: failsThenReturns(3, [hotel('h1', 70)]), B: returns([hotel('h1', 90)]) });
    expect(calls.A).toBe(3);
    expect(found(result).bestOffer.supplier).toBe('B');
  });

  it('Non-retryable supplier errors are not retried', async () => {
    const { result, calls } = await search({
      A: async () => {
        throw ApplicationFailure.nonRetryable('HTTP 400', SUPPLIER_ERROR_TYPES.clientError);
      },
      B: returns([hotel('h1', 90)]),
    });
    expect(calls.A).toBe(1);
    expect(found(result).bestOffer.supplier).toBe('B');
  });

  it('User cancels mid-way → in-flight supplier calls are cancelled and the workflow ends as Cancelled', async () => {
    const probeA: SlowProbe = { started: false };
    const probeB: SlowProbe = { started: false };
    const h = harness({ A: slow(30_000, [], probeA), B: slow(30_000, [], probeB) });

    const { error, status, elapsed } = await h.run(async (start) => {
      const handle = await start();
      await waitFor(() => probeA.started && probeB.started, 10_000, 'both supplier calls to start');
      const cancelledAt = Date.now();
      await handle.cancel();
      const error = await handle.result().then(
        () => undefined,
        (e: unknown) => e,
      );
      const elapsed = Date.now() - cancelledAt;
      await waitFor(() => !!probeA.cancelledWith && !!probeB.cancelledWith, 10_000, 'activities to observe cancellation');
      return { error, status: (await handle.describe()).status.name, elapsed };
    });

    expect(error).toBeInstanceOf(WorkflowFailedError);
    expect((error as WorkflowFailedError).cause).toBeInstanceOf(CancelledFailure);
    expect(status).toBe('CANCELLED');
    expect(elapsed).toBeLessThan(3_000);
    expectCancelledByWorkflow(probeA);
    expectCancelledByWorkflow(probeB);
  });
});

// ---- input handling ----------------------------------------------------------------------------

describe('searchHotelsWorkflow: input handling', () => {
  it('passes the search and the simulated behaviour to each supplier', async () => {
    const { requests } = await search({ A: returns([hotel('h1', 1)]), B: returns([]) });
    expect(requests).toEqual(
      expect.arrayContaining([
        { supplier: 'A', city: 'Paris', checkIn: '2030-05-01', checkOut: '2030-05-03' },
        { supplier: 'B', city: 'Paris', checkIn: '2030-05-01', checkOut: '2030-05-03' },
      ]),
    );

    const h = harness({ A: returns([hotel('h1', 1)]), B: returns([]) });
    await h.run(async (start) => (await start({ ...SEARCH, simulate: { B: 'flaky' } })).result());
    expect(h.requests.find((r) => r.supplier === 'B')?.behavior).toBe('flaky');
    expect(h.requests.find((r) => r.supplier === 'A')?.behavior).toBeUndefined();
  });

  it('rejects invalid input without calling suppliers', async () => {
    const { error, calls } = await searchError(
      { A: returns([]), B: returns([]) },
      { city: '', checkIn: 'nope', checkOut: '2030-01-01' },
    );
    expect((error.cause as ApplicationFailure).type).toBe(ERROR_TYPES.invalidInput);
    expect(calls).toEqual({ A: 0, B: 0 });
  });
});
