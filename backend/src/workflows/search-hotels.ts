import {
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  TimeoutFailure,
  isCancellation,
  log,
  proxyActivities,
} from '@temporalio/workflow';
import type { SupplierActivities } from '../activities';
import { selectCheapest } from '../shared/select-cheapest';
import {
  ERROR_TYPES,
  NO_HOTELS_FOUND,
  SearchInput,
  SearchResult,
  SUPPLIERS,
  SupplierName,
  SupplierOutcome,
  SupplierSummary,
} from '../shared/types';
import { validateSearchInput } from '../shared/validation';

/** Total time budget per supplier, retries included. A slower supplier is cancelled and skipped. */
export const SUPPLIER_DEADLINE_MS = 5_000;

export const ACTIVITY_RETRY_POLICY = {
  initialInterval: '200ms',
  backoffCoefficient: 2,
  maximumInterval: '1s',
  maximumAttempts: 3,
  nonRetryableErrorTypes: ['SupplierClientError', 'SupplierBadResponse'],
} as const;

const { fetchSupplierHotels } = proxyActivities<SupplierActivities>({
  startToCloseTimeout: SUPPLIER_DEADLINE_MS,
  // Activities heartbeat every 500ms; heartbeats are how they learn they were cancelled.
  heartbeatTimeout: '2s',
  retry: { ...ACTIVITY_RETRY_POLICY, nonRetryableErrorTypes: [...ACTIVITY_RETRY_POLICY.nonRetryableErrorTypes] },
});

function describeError(err: unknown): string {
  if (err instanceof ActivityFailure && err.cause) return err.cause.message;
  return err instanceof Error ? err.message : String(err);
}

async function querySupplier(supplier: SupplierName, input: SearchInput): Promise<SupplierOutcome> {
  try {
    const hotels = await CancellationScope.withTimeout(SUPPLIER_DEADLINE_MS, () =>
      fetchSupplierHotels({
        supplier,
        city: input.city,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        ...(input.simulate?.[supplier] ? { behavior: input.simulate[supplier] } : {}),
      }),
    );
    return { supplier, status: hotels.length > 0 ? 'ok' : 'empty', hotels };
  } catch (err) {
    // The whole workflow was cancelled (user cancelled the search): propagate, do not swallow.
    if (CancellationScope.current().consideredCancelled) throw err;

    if (isCancellation(err) || (err instanceof ActivityFailure && err.cause instanceof TimeoutFailure)) {
      log.warn('Supplier exceeded deadline, skipping it', { supplier, deadlineMs: SUPPLIER_DEADLINE_MS });
      return { supplier, status: 'timeout', hotels: [], error: `No response within ${SUPPLIER_DEADLINE_MS / 1000}s` };
    }
    log.warn('Supplier failed', { supplier, error: describeError(err) });
    return { supplier, status: 'error', hotels: [], error: describeError(err) };
  }
}

const summarize = (o: SupplierOutcome): SupplierSummary => ({
  supplier: o.supplier,
  status: o.status,
  hotelCount: o.hotels.length,
  ...(o.error ? { error: o.error } : {}),
});

/**
 * Queries every supplier in parallel and returns the cheapest offer.
 *
 * - Supplier errors and timeouts are tolerated as long as one supplier answers.
 * - Equal prices: Supplier A wins (suppliers are compared in SUPPLIERS order).
 * - All suppliers answered but none had hotels: `{ status: 'no_results' }`.
 * - Every supplier failed: the workflow fails with an `AllSuppliersFailed` ApplicationFailure.
 * - Workflow cancelled: in-flight activities are cancelled and the workflow ends as Cancelled.
 */
export async function searchHotelsWorkflow(rawInput: SearchInput): Promise<SearchResult> {
  const validation = validateSearchInput(rawInput);
  if (!validation.ok || !validation.value) {
    throw ApplicationFailure.nonRetryable('Invalid search input', ERROR_TYPES.invalidInput, validation.errors);
  }
  const input = validation.value;

  let outcomes: SupplierOutcome[];
  try {
    outcomes = await Promise.all(SUPPLIERS.map((supplier) => querySupplier(supplier, input)));
  } catch (err) {
    if (isCancellation(err)) log.info('Search cancelled, supplier calls were cancelled', { city: input.city });
    throw err;
  }

  const suppliers = outcomes.map(summarize);
  if (outcomes.every((o) => o.status === 'error' || o.status === 'timeout')) {
    throw ApplicationFailure.nonRetryable('All suppliers failed', ERROR_TYPES.allSuppliersFailed, suppliers);
  }

  const bestOffer = selectCheapest(outcomes);
  if (!bestOffer) return { status: 'no_results', message: NO_HOTELS_FOUND, suppliers };
  return { status: 'found', bestOffer, suppliers };
}
