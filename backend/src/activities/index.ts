import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { Hotel, SupplierRequest } from '../shared/types';

export interface ActivityDeps {
  supplierBaseUrl: string;
  /** How often to heartbeat while waiting for the supplier (heartbeats deliver cancellation). */
  heartbeatIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

export const SUPPLIER_ERROR_TYPES = {
  serverError: 'SupplierServerError', // 5xx, network errors: retryable
  clientError: 'SupplierClientError', // 4xx: our request is wrong, retrying will not help
  badResponse: 'SupplierBadResponse', // payload does not match the contract
} as const;

/** Validates the supplier payload and drops hotels that do not match the contract. */
export function parseSupplierHotels(body: unknown): Hotel[] {
  const hotels = (body as { hotels?: unknown })?.hotels;
  if (!Array.isArray(hotels)) {
    throw ApplicationFailure.nonRetryable('Supplier response has no "hotels" array', SUPPLIER_ERROR_TYPES.badResponse);
  }
  return hotels.flatMap((h): Hotel[] => {
    const { hotelId, name, price } = (h ?? {}) as Record<string, unknown>;
    if (typeof hotelId !== 'string' || typeof name !== 'string') return [];
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) return [];
    return [{ hotelId, name, price }];
  });
}

export function createActivities(deps: ActivityDeps) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const heartbeatIntervalMs = deps.heartbeatIntervalMs ?? 500;

  return {
    /**
     * Fetches the hotel list from one supplier.
     * Throws a retryable failure on 5xx/network errors and a non-retryable one on 4xx or bad payloads.
     * The HTTP request is aborted as soon as Temporal cancels the activity.
     */
    async fetchSupplierHotels(request: SupplierRequest): Promise<Hotel[]> {
      const ctx = Context.current();
      const url = new URL(`/supplier${request.supplier}/hotels`, deps.supplierBaseUrl);
      url.searchParams.set('city', request.city);
      url.searchParams.set('checkIn', request.checkIn);
      url.searchParams.set('checkOut', request.checkOut);
      if (request.behavior) url.searchParams.set('behavior', request.behavior);

      ctx.heartbeat();
      const heartbeat = setInterval(() => ctx.heartbeat(), heartbeatIntervalMs);
      try {
        let response: Response;
        try {
          response = await fetchImpl(url, {
            signal: ctx.cancellationSignal,
            headers: { 'x-request-id': ctx.info.workflowExecution?.workflowId ?? ctx.info.activityId, accept: 'application/json' },
          });
        } catch (err) {
          if (ctx.cancellationSignal.aborted) throw err; // let the SDK report the cancellation
          throw ApplicationFailure.retryable(
            `Supplier ${request.supplier} unreachable: ${(err as Error).message}`,
            SUPPLIER_ERROR_TYPES.serverError,
          );
        }

        if (response.status >= 500) {
          throw ApplicationFailure.retryable(
            `Supplier ${request.supplier} responded with HTTP ${response.status}`,
            SUPPLIER_ERROR_TYPES.serverError,
          );
        }
        if (!response.ok) {
          throw ApplicationFailure.nonRetryable(
            `Supplier ${request.supplier} rejected the request with HTTP ${response.status}`,
            SUPPLIER_ERROR_TYPES.clientError,
          );
        }

        let body: unknown;
        try {
          body = await response.json();
        } catch (err) {
          if (ctx.cancellationSignal.aborted) throw err;
          throw ApplicationFailure.nonRetryable(
            `Supplier ${request.supplier} returned invalid JSON`,
            SUPPLIER_ERROR_TYPES.badResponse,
          );
        }
        return parseSupplierHotels(body);
      } finally {
        clearInterval(heartbeat);
      }
    },
  };
}

export type SupplierActivities = ReturnType<typeof createActivities>;
