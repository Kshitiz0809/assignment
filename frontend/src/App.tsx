import { useEffect, useRef, useState } from 'react';
import { ApiError, cancelSearch, newSearchId, searchHotels } from './api';
import { SearchForm } from './components/SearchForm';
import { SupplierList } from './components/SupplierList';
import { nights } from './dates';
import { SearchRequest, SearchResponse, SupplierSummary } from './types';

type State =
  | { kind: 'idle' }
  | { kind: 'loading'; searchId: string; request: SearchRequest }
  | { kind: 'done'; request: SearchRequest; response: SearchResponse }
  | { kind: 'error'; message: string; suppliers?: SupplierSummary[] }
  | { kind: 'cancelled' };

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export default function App() {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [elapsed, setElapsed] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (state.kind !== 'loading') return;
    setElapsed(0);
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(timer);
  }, [state]);

  // Abort an in-flight search if the page goes away.
  useEffect(() => () => abortRef.current?.abort(), []);

  async function runSearch(request: SearchRequest) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const searchId = newSearchId();
    setState({ kind: 'loading', searchId, request });
    try {
      const response = await searchHotels(request, searchId, controller.signal);
      if (!controller.signal.aborted) setState({ kind: 'done', request, response });
    } catch (err) {
      if (controller.signal.aborted) return; // cancel() already updated the state
      if (err instanceof ApiError) {
        const suppliers = Array.isArray(err.details) ? (err.details as SupplierSummary[]) : undefined;
        setState({ kind: 'error', message: err.message, suppliers });
      } else {
        setState({ kind: 'error', message: 'Something went wrong. Please try again.' });
      }
    }
  }

  function cancel() {
    if (state.kind !== 'loading') return;
    abortRef.current?.abort();
    void cancelSearch(state.searchId);
    setState({ kind: 'cancelled' });
  }

  return (
    <main className="container">
      <header>
        <h1>Hotel Rate Comparator</h1>
        <p className="muted">Compares live rates from Supplier A and Supplier B and shows you the cheapest.</p>
      </header>

      <SearchForm disabled={state.kind === 'loading'} onSearch={runSearch} />

      <section aria-live="polite" className="results">
        {state.kind === 'loading' && (
          <div className="card loading" role="status">
            <span className="spinner" aria-hidden="true" />
            <div>
              <p>
                Comparing rates for <strong>{state.request.city}</strong>… <span className="muted">{elapsed}s</span>
              </p>
              <p className="muted small">Suppliers that take longer than 5 seconds are skipped.</p>
            </div>
            <button type="button" className="secondary" onClick={cancel}>
              Cancel
            </button>
          </div>
        )}

        {state.kind === 'done' && state.response.status === 'found' && (
          <div className="card result" data-testid="result">
            <p className="eyebrow">Best rate</p>
            <h2>{state.response.bestOffer.name}</h2>
            <p className="price">
              {usd.format(state.response.bestOffer.price)}
              <span className="muted small">
                {' '}
                total for {nights(state.request.checkIn, state.request.checkOut)} night
                {nights(state.request.checkIn, state.request.checkOut) === 1 ? '' : 's'}
              </span>
            </p>
            <p>
              via <span className="badge">Supplier {state.response.bestOffer.supplier}</span>
            </p>
            <SupplierList suppliers={state.response.suppliers} />
          </div>
        )}

        {state.kind === 'done' && state.response.status === 'no_results' && (
          <div className="card notice" data-testid="no-results">
            <h2>{state.response.message}</h2>
            <p className="muted">
              No supplier has availability in {state.request.city} for these dates. Try another city or other dates.
            </p>
            <SupplierList suppliers={state.response.suppliers} />
          </div>
        )}

        {state.kind === 'error' && (
          <div className="card error" role="alert">
            <h2>Search failed</h2>
            <p>{state.message}</p>
            {state.suppliers && <SupplierList suppliers={state.suppliers} />}
          </div>
        )}

        {state.kind === 'cancelled' && (
          <div className="card notice" data-testid="cancelled">
            <p>Search cancelled.</p>
          </div>
        )}
      </section>
    </main>
  );
}
