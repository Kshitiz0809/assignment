import request from 'supertest';
import { createApp } from '../src/api/app';
import { SearchError } from '../src/search/errors';
import { HotelSearchService } from '../src/search/service';
import { SearchInput, SearchResult } from '../src/shared/types';

const NOW = new Date('2030-01-01T12:00:00Z');
const body = { city: 'Paris', checkIn: '2030-05-01', checkOut: '2030-05-03' };

const found: SearchResult = {
  status: 'found',
  bestOffer: { hotelId: 'h1', name: 'Hotel One', price: 199.5, supplier: 'B' },
  suppliers: [
    { supplier: 'A', status: 'error', hotelCount: 0, error: 'HTTP 500' },
    { supplier: 'B', status: 'ok', hotelCount: 3 },
  ],
};

function fakeService(impl: Partial<HotelSearchService> = {}) {
  return {
    search: jest.fn<Promise<SearchResult>, [SearchInput, string]>(impl.search ?? (async () => found)),
    cancel: jest.fn<Promise<boolean>, [string]>(impl.cancel ?? (async () => true)),
  };
}

const appWith = (service: HotelSearchService, allowSimulation = true) =>
  createApp({ searchService: service, allowSimulation, now: () => NOW });

describe('POST /api/search-hotels', () => {
  it('returns the cheapest offer', async () => {
    const service = fakeService();
    const res = await request(appWith(service)).post('/api/search-hotels').send(body).expect(200);
    expect(res.body).toEqual({ searchId: expect.any(String), ...found });
    expect(service.search).toHaveBeenCalledWith(body, res.body.searchId);
  });

  it('uses the client-supplied searchId', async () => {
    const service = fakeService();
    const res = await request(appWith(service))
      .post('/api/search-hotels')
      .send({ ...body, searchId: 'search-12345' })
      .expect(200);
    expect(res.body.searchId).toBe('search-12345');
    expect(service.search.mock.calls[0][1]).toBe('search-12345');
  });

  it('returns "No hotels found" when nothing matched', async () => {
    const service = fakeService({
      search: async () => ({ status: 'no_results', message: 'No hotels found', suppliers: [] }),
    });
    const res = await request(appWith(service)).post('/api/search-hotels').send(body).expect(200);
    expect(res.body).toMatchObject({ status: 'no_results', message: 'No hotels found' });
  });

  it('rejects invalid input with 400 and field errors, without starting a search', async () => {
    const service = fakeService();
    const res = await request(appWith(service))
      .post('/api/search-hotels')
      .send({ city: '', checkIn: '2030-05-03', checkOut: '2030-05-01' })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual({ city: expect.any(String), checkOut: expect.any(String) });
    expect(service.search).not.toHaveBeenCalled();
  });

  it('rejects check-in dates in the past', async () => {
    const res = await request(appWith(fakeService()))
      .post('/api/search-hotels')
      .send({ ...body, checkIn: '2029-12-01', checkOut: '2029-12-03' })
      .expect(400);
    expect(res.body.error.details.checkIn).toMatch(/past/);
  });

  it('rejects malformed JSON and bad search ids', async () => {
    await request(appWith(fakeService()))
      .post('/api/search-hotels')
      .set('content-type', 'application/json')
      .send('{"city":')
      .expect(400);
    await request(appWith(fakeService())).post('/api/search-hotels').send({ ...body, searchId: 'x' }).expect(400);
  });

  it('strips simulate when simulation is disabled', async () => {
    const service = fakeService();
    await request(appWith(service, false))
      .post('/api/search-hotels')
      .send({ ...body, simulate: { A: 'error' } })
      .expect(200);
    expect(service.search.mock.calls[0][0]).toEqual(body);
  });

  it('forwards simulate when simulation is enabled', async () => {
    const service = fakeService();
    await request(appWith(service)).post('/api/search-hotels').send({ ...body, simulate: { A: 'error' } }).expect(200);
    expect(service.search.mock.calls[0][0].simulate).toEqual({ A: 'error' });
  });

  it.each([
    ['ALL_SUPPLIERS_FAILED', 502],
    ['CANCELLED', 499],
    ['TIMEOUT', 504],
    ['UNAVAILABLE', 503],
    ['DUPLICATE_SEARCH', 409],
    ['INTERNAL', 500],
  ] as const)('maps %s to HTTP %i', async (code, status) => {
    const service = fakeService({
      search: async () => {
        throw new SearchError(code, `message for ${code}`);
      },
    });
    const res = await request(appWith(service)).post('/api/search-hotels').send(body).expect(status);
    expect(res.body.error).toMatchObject({ code, message: `message for ${code}` });
  });

  it('hides unexpected errors behind a generic 500', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const service = fakeService({
      search: async () => {
        throw new Error('secret stack detail');
      },
    });
    const res = await request(appWith(service)).post('/api/search-hotels').send(body).expect(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  it('cancels the search when the client disconnects', async () => {
    let release!: () => void;
    const service = fakeService({
      search: () =>
        new Promise<SearchResult>((resolve) => {
          release = () => resolve(found);
        }),
    });
    const server = appWith(service).listen(0);
    const port = (server.address() as { port: number }).port;
    const controller = new AbortController();
    const pending = fetch(`http://127.0.0.1:${port}/api/search-hotels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, searchId: 'disconnect-1' }),
      signal: controller.signal,
    }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 100));
    controller.abort();
    await pending;
    await new Promise((r) => setTimeout(r, 100));
    expect(service.cancel).toHaveBeenCalledWith('disconnect-1');
    release();
    await new Promise<void>((r) => server.close(() => r()));
  });
});

describe('POST /api/search-hotels/:searchId/cancel', () => {
  it('returns 202 when a running search was cancelled', async () => {
    const service = fakeService();
    const res = await request(appWith(service)).post('/api/search-hotels/search-12345/cancel').expect(202);
    expect(res.body).toEqual({ searchId: 'search-12345', cancelled: true });
    expect(service.cancel).toHaveBeenCalledWith('search-12345');
  });

  it('returns 404 when there is no running search', async () => {
    const service = fakeService({ cancel: async () => false });
    await request(appWith(service)).post('/api/search-hotels/search-12345/cancel').expect(404);
  });
});

describe('GET /api/health', () => {
  it('responds ok', async () => {
    await request(appWith(fakeService())).get('/api/health').expect(200, { ok: true });
  });
});
