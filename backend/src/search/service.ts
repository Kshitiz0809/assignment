import {
  Client,
  Connection,
  WorkflowExecutionAlreadyStartedError,
  WorkflowFailedError,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { ApplicationFailure, CancelledFailure, Duration, TimeoutFailure } from '@temporalio/common';
import { ERROR_TYPES, SearchInput, SearchResult } from '../shared/types';
import { searchHotelsWorkflow } from '../workflows';
import { SearchError } from './errors';

/** What the HTTP layer needs; lets the API be tested without a Temporal server. */
export interface HotelSearchService {
  /** Runs a search to completion. Rejects with SearchError. */
  search(input: SearchInput, searchId: string): Promise<SearchResult>;
  /** Requests cancellation. Resolves false if the search does not exist or already finished. */
  cancel(searchId: string): Promise<boolean>;
}

export const workflowIdFor = (searchId: string) => `hotel-search-${searchId}`;

export interface TemporalSearchServiceOptions {
  taskQueue: string;
  /** Either an existing client, or connection settings to create one lazily. */
  client?: Client;
  address?: string;
  namespace?: string;
  workflowExecutionTimeout?: Duration;
}

export class TemporalHotelSearchService implements HotelSearchService {
  private clientPromise?: Promise<Client>;

  constructor(private readonly options: TemporalSearchServiceOptions) {
    if (options.client) this.clientPromise = Promise.resolve(options.client);
  }

  private getClient(): Promise<Client> {
    if (!this.clientPromise) {
      this.clientPromise = Connection.connect({ address: this.options.address ?? 'localhost:7233' })
        .then((connection) => new Client({ connection, namespace: this.options.namespace ?? 'default' }))
        .catch((err) => {
          this.clientPromise = undefined; // retry on the next request
          throw err;
        });
    }
    return this.clientPromise;
  }

  async search(input: SearchInput, searchId: string): Promise<SearchResult> {
    let client: Client;
    try {
      client = await this.getClient();
    } catch (err) {
      throw new SearchError('UNAVAILABLE', 'Search service is unavailable (cannot reach Temporal)', String(err));
    }

    try {
      const handle = await client.workflow.start(searchHotelsWorkflow, {
        taskQueue: this.options.taskQueue,
        workflowId: workflowIdFor(searchId),
        args: [input],
        workflowExecutionTimeout: this.options.workflowExecutionTimeout ?? '30s',
      });
      return await handle.result();
    } catch (err) {
      throw toSearchError(err);
    }
  }

  async cancel(searchId: string): Promise<boolean> {
    const client = await this.getClient();
    try {
      const handle = client.workflow.getHandle(workflowIdFor(searchId));
      const { status } = await handle.describe();
      if (status.name !== 'RUNNING') return false;
      await handle.cancel();
      return true;
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return false;
      throw err;
    }
  }
}

export function toSearchError(err: unknown): SearchError {
  if (err instanceof SearchError) return err;
  if (err instanceof WorkflowExecutionAlreadyStartedError) {
    return new SearchError('DUPLICATE_SEARCH', 'A search with this id already exists');
  }
  if (err instanceof WorkflowFailedError) {
    const cause = err.cause;
    if (cause instanceof CancelledFailure) return new SearchError('CANCELLED', 'Search was cancelled');
    if (cause instanceof TimeoutFailure) return new SearchError('TIMEOUT', 'Search timed out');
    if (cause instanceof ApplicationFailure) {
      if (cause.type === ERROR_TYPES.allSuppliersFailed) {
        return new SearchError(
          'ALL_SUPPLIERS_FAILED',
          'All hotel suppliers failed to respond. Please try again.',
          cause.details?.[0],
        );
      }
      if (cause.type === ERROR_TYPES.invalidInput) {
        return new SearchError('VALIDATION_ERROR', 'Invalid search input', cause.details?.[0]);
      }
    }
    return new SearchError('INTERNAL', 'Search failed unexpectedly', cause?.message);
  }
  return new SearchError('INTERNAL', 'Search failed unexpectedly', err instanceof Error ? err.message : String(err));
}
