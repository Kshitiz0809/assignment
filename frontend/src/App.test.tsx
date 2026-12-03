import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

async function searchFor(city = 'Paris') {
  const user = userEvent.setup();
  render(<App />);
  await user.type(screen.getByLabelText('City'), city);
  await user.click(screen.getByRole('button', { name: 'Search' }));
  return user;
}

const requestBody = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body as string);

describe('App', () => {
  it('shows a loading state, then the cheapest hotel, price and supplier', async () => {
    let respond!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => (respond = resolve)));

    await searchFor('Paris');

    expect(screen.getByRole('status')).toHaveTextContent('Comparing rates for Paris');
    expect(screen.getByRole('button', { name: 'Searching…' })).toBeDisabled();

    const body = requestBody();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/search-hotels');
    expect(body).toMatchObject({ city: 'Paris', checkIn: expect.any(String), checkOut: expect.any(String) });
    expect(body.searchId).toEqual(expect.any(String));

    respond(
      json(200, {
        searchId: body.searchId,
        status: 'found',
        bestOffer: { hotelId: 'h1', name: 'Le Petit Montmartre', price: 351.2, supplier: 'B' },
        suppliers: [
          { supplier: 'A', status: 'timeout', hotelCount: 0, error: 'No response within 5s' },
          { supplier: 'B', status: 'ok', hotelCount: 4 },
        ],
      }),
    );

    const result = await screen.findByTestId('result');
    expect(within(result).getByRole('heading')).toHaveTextContent('Le Petit Montmartre');
    expect(result).toHaveTextContent('$351.20');
    expect(result).toHaveTextContent('total for 2 nights');
    expect(result).toHaveTextContent('Supplier B');
    expect(result).toHaveTextContent('Supplier A: timed out');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows "No hotels found" when no supplier has hotels', async () => {
    fetchMock.mockResolvedValue(
      json(200, {
        searchId: 'x',
        status: 'no_results',
        message: 'No hotels found',
        suppliers: [
          { supplier: 'A', status: 'empty', hotelCount: 0 },
          { supplier: 'B', status: 'empty', hotelCount: 0 },
        ],
      }),
    );
    await searchFor('Atlantis');
    expect(await screen.findByTestId('no-results')).toHaveTextContent('No hotels found');
  });

  it('shows a clear error when all suppliers fail', async () => {
    fetchMock.mockResolvedValue(
      json(502, {
        error: {
          code: 'ALL_SUPPLIERS_FAILED',
          message: 'All hotel suppliers failed to respond. Please try again.',
          details: [
            { supplier: 'A', status: 'error', hotelCount: 0, error: 'HTTP 500' },
            { supplier: 'B', status: 'timeout', hotelCount: 0 },
          ],
        },
      }),
    );
    await searchFor();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('None of our hotel suppliers responded');
    expect(alert).toHaveTextContent('Supplier A: failed');
    expect(alert).toHaveTextContent('Supplier B: timed out');
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
  });

  it('shows the server validation message', async () => {
    fetchMock.mockResolvedValue(json(400, { error: { code: 'VALIDATION_ERROR', message: 'Invalid search input' } }));
    await searchFor();
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid search input');
  });

  it('shows an error when the backend cannot be reached', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await searchFor();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server');
  });

  it('validates the form before calling the API', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByText('Please enter a city.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('City'), 'Paris');
    const checkIn = screen.getByLabelText('Check-in') as HTMLInputElement;
    const checkOut = screen.getByLabelText('Check-out');
    await user.clear(checkOut);
    await user.type(checkOut, checkIn.value);
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByText('Check-out must be after check-in.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lets the user cancel a running search', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith('/cancel')) return Promise.resolve(json(202, { cancelled: true }));
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });

    const user = await searchFor();
    const searchId = requestBody().searchId;
    await user.click(within(screen.getByRole('status')).getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByTestId('cancelled')).toHaveTextContent('Search cancelled');
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(`/api/search-hotels/${searchId}/cancel`, { method: 'POST' }),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
  });

  it('sends the simulated supplier behaviour when chosen', async () => {
    fetchMock.mockResolvedValue(json(200, { searchId: 'x', status: 'no_results', message: 'No hotels found', suppliers: [] }));
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByLabelText('City'), 'Paris');
    await user.click(screen.getByText('Simulate supplier behaviour (dev)'));
    await user.selectOptions(screen.getByLabelText('Supplier A'), 'error');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByTestId('no-results');
    expect(requestBody().simulate).toEqual({ A: 'error' });
  });
});
