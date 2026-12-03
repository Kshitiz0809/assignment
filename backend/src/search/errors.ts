export type SearchErrorCode =
  | 'VALIDATION_ERROR'
  | 'ALL_SUPPLIERS_FAILED'
  | 'CANCELLED'
  | 'TIMEOUT'
  | 'DUPLICATE_SEARCH'
  | 'UNAVAILABLE'
  | 'INTERNAL';

export class SearchError extends Error {
  constructor(
    public readonly code: SearchErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'SearchError';
  }
}
