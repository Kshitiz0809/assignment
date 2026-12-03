import { WorkflowFailedError } from '@temporalio/client';
import { ApplicationFailure, CancelledFailure, TimeoutFailure, WorkflowExecutionAlreadyStartedError } from '@temporalio/common';
import { SearchError } from '../src/search/errors';
import { toSearchError, workflowIdFor } from '../src/search/service';
import { ERROR_TYPES } from '../src/shared/types';

const failed = (cause: Error) => new WorkflowFailedError('Workflow execution failed', cause, 'NON_RETRYABLE_FAILURE' as never);

describe('toSearchError (Temporal → domain errors)', () => {
  it('maps a cancelled workflow', () => {
    expect(toSearchError(failed(new CancelledFailure('CANCELLED'))).code).toBe('CANCELLED');
  });

  it('maps AllSuppliersFailed and keeps the supplier summaries', () => {
    const suppliers = [{ supplier: 'A', status: 'error', hotelCount: 0 }];
    const err = toSearchError(failed(ApplicationFailure.nonRetryable('x', ERROR_TYPES.allSuppliersFailed, suppliers)));
    expect(err).toMatchObject({ code: 'ALL_SUPPLIERS_FAILED', details: suppliers });
  });

  it('maps invalid input', () => {
    const err = toSearchError(failed(ApplicationFailure.nonRetryable('x', ERROR_TYPES.invalidInput, { city: 'req' })));
    expect(err).toMatchObject({ code: 'VALIDATION_ERROR', details: { city: 'req' } });
  });

  it('maps a workflow timeout', () => {
    expect(toSearchError(failed(new TimeoutFailure('timed out', undefined, 'START_TO_CLOSE' as never))).code).toBe('TIMEOUT');
  });

  it('maps a duplicate search id', () => {
    expect(toSearchError(new WorkflowExecutionAlreadyStartedError('exists', 'wf', 'type')).code).toBe('DUPLICATE_SEARCH');
  });

  it('maps anything else to INTERNAL and passes SearchErrors through', () => {
    expect(toSearchError(failed(ApplicationFailure.nonRetryable('boom', 'Other'))).code).toBe('INTERNAL');
    expect(toSearchError(new Error('boom')).code).toBe('INTERNAL');
    const original = new SearchError('UNAVAILABLE', 'down');
    expect(toSearchError(original)).toBe(original);
  });

  it('derives the workflow id from the search id', () => {
    expect(workflowIdFor('abc12345')).toBe('hotel-search-abc12345');
  });
});
