# Hotel Rate Comparator (Temporal + Node.js + React)

Search hotels by city and dates, and get the cheapest rate across two suppliers. The backend runs each
search as a [Temporal](https://temporal.io) workflow. The workflow queries Supplier A and Supplier B in
parallel, retries transient failures, skips suppliers that take longer than 5 seconds, and returns the
cheapest offer. Users can cancel a search, and the workflow then stops cleanly.

```
┌────────────┐  POST /api/search-hotels   ┌───────────────┐  start + await   ┌──────────────────┐
│  React UI  │ ─────────────────────────▶ │  Express API  │ ───────────────▶ │ Temporal server  │
│  (Vite)    │ ◀───────────────────────── │  :3001        │ ◀─────────────── │  :7233 (UI 8233) │
└────────────┘  best offer / error        └───────────────┘   result         └────────┬─────────┘
      │  POST /api/search-hotels/:id/cancel        ▲                                  │ tasks
      └────────────────────────────────────────────┘                                  ▼
                                                    ┌──────────────────────────────────────────────┐
                                                    │ Worker: searchHotelsWorkflow                 │
                                                    │   ├─ fetchSupplierHotels(A) ─┐  in parallel, │
                                                    │   └─ fetchSupplierHotels(B) ─┘  5s deadline  │
                                                    └──────────────┬───────────────────────────────┘
                                                                   │ HTTP
                                              GET /supplierA/hotels, GET /supplierB/hotels (mocks)
```

## Contents

- [Quick start](#quick-start)
- [Scripts](#scripts)
- [How it works](#how-it-works)
- [API](#api)
- [Mock supplier APIs](#mock-supplier-apis)
- [Tests](#tests)
- [Project structure](#project-structure)
- [Configuration](#configuration)
- [Assumptions and known limitations](#assumptions-and-known-limitations)

## Quick start

**Prerequisites:** Node.js 18.18 or later (developed on Node 22) and npm. You do not need to install
Docker or the Temporal CLI. `npm run temporal` starts a local Temporal dev server through the Temporal
SDK, which downloads the binary on first run (about a minute; internet access required).

```bash
npm install
npm run dev
```

`npm run dev` starts four processes in one terminal:

| Process  | What it is                                                      | URL                                |
| -------- | --------------------------------------------------------------- | ---------------------------------- |
| temporal | Temporal dev server (in-memory)                                 | `localhost:7233`, UI http://localhost:8233 |
| server   | Express: `/api/search-hotels` and the mock `/supplierA`, `/supplierB` | http://localhost:3001        |
| worker   | Temporal worker (workflow + activities)                         |                                    |
| web      | React app (Vite dev server, proxies `/api` to :3001)            | **http://localhost:5173**          |

Open http://localhost:5173 and search for one of the demo cities: Delhi, Mumbai, Goa, Bangalore, Paris,
London, New York, Tokyo, Dubai or Singapore. Any other city returns "No hotels found". To try the
failure paths, open **"Simulate supplier behaviour (dev)"** below the form and choose a behaviour for each
supplier. Each search appears as a workflow in the Temporal UI at http://localhost:8233.

### Running the pieces separately

Run each of these in its own terminal:

```bash
npm run temporal   # 1. Temporal dev server (or: temporal server start-dev)
npm run server     # 2. API + mock suppliers on :3001
npm run worker     # 3. Temporal worker (retries until Temporal is reachable)
npm run frontend   # 4. React app on :5173
```

If you already have a Temporal server (Temporal CLI `temporal server start-dev`, or Docker), skip step 1
and set `TEMPORAL_ADDRESS` if it is not `localhost:7233`.

## Scripts

All scripts run from the repository root (npm workspaces: `backend`, `frontend`).

| Script                  | Description                                                    |
| ----------------------- | -------------------------------------------------------------- |
| `npm run dev`           | Temporal + API + worker + frontend together                    |
| `npm run temporal`      | Local Temporal dev server on :7233, Web UI on :8233            |
| `npm run server`        | Backend API and mock suppliers (ts-node)                       |
| `npm run worker`        | Temporal worker (ts-node)                                      |
| `npm run frontend`      | Vite dev server                                                |
| `npm test`              | All backend and frontend tests                                 |
| `npm run test:backend`  | Backend unit, workflow and end-to-end tests (Jest)             |
| `npm run test:frontend` | React component tests (Vitest + Testing Library)               |
| `npm run test:coverage` | Backend tests with a coverage report                           |
| `npm run typecheck`     | `tsc --noEmit` for both packages                               |
| `npm run build`         | Compile the backend to `backend/dist`, build the frontend to `frontend/dist` |

After `npm run build`, start the compiled backend with `npm run start:server -w backend` and
`npm run start:worker -w backend`.

## How it works

### Workflow: `searchHotelsWorkflow` ([backend/src/workflows/search-hotels.ts](backend/src/workflows/search-hotels.ts))

1. It validates the input (the same validator as the API, so the workflow is safe to call directly).
2. It calls `fetchSupplierHotels` for **Supplier A and Supplier B in parallel** (`Promise.all`).
3. Each supplier call runs inside `CancellationScope.withTimeout(5s)`. If a supplier has not answered
   within 5 seconds, **retries included**, the scope cancels its activity and the workflow continues
   with the other supplier. The activity heartbeats every 500 ms, receives the cancellation and aborts its
   HTTP request.
4. Activity retry policy: 3 attempts, 200 ms initial backoff, ×2, 1 s cap. HTTP 5xx and network errors
   are retried. HTTP 4xx and malformed payloads are non-retryable (`SupplierClientError`,
   `SupplierBadResponse`).
5. Each supplier ends up `ok`, `empty`, `error` or `timeout`. The workflow then:
   - picks the **cheapest** hotel across both lists. **On a tie, Supplier A wins.** Prices are compared
     to the cent, then by supplier order (A before B), then by list order. See
     [select-cheapest.ts](backend/src/shared/select-cheapest.ts).
   - returns `{ status: 'no_results', message: 'No hotels found' }` if suppliers answered but none
     had hotels.
   - **fails** with an `AllSuppliersFailed` ApplicationFailure if every supplier failed or timed out.
     The failure carries the per-supplier status.
6. **Cancellation.** If the workflow is cancelled (the user pressed Cancel or closed the request), the
   root scope's cancellation reaches both in-flight activities. They abort their HTTP calls, and the
   workflow ends with status **Cancelled**, not Failed.

The API starts one workflow per search, with workflow id `hotel-search-<searchId>` and a 30-second
execution timeout, then waits for its result. If the HTTP client disconnects before the answer, the
API cancels the workflow.

### Outcome matrix

| Supplier A          | Supplier B   | Result                                      |
| ------------------- | ------------ | ------------------------------------------- |
| ok                  | ok           | cheaper of the two (A on a tie)             |
| error / timeout     | ok           | B's cheapest                                |
| empty               | ok           | B's cheapest                                |
| empty               | empty        | `no_results`: "No hotels found"             |
| empty               | error        | `no_results` (a supplier did answer)        |
| error / timeout     | error / timeout | **error**: HTTP 502 `ALL_SUPPLIERS_FAILED` |

The same rules apply with A and B swapped.

## API

### `POST /api/search-hotels`

Request body:

```json
{ "city": "Paris", "checkIn": "2027-01-10", "checkOut": "2027-01-12", "searchId": "optional-uuid", "simulate": { "A": "error" } }
```

- `city`: required, 1–100 characters (case-insensitive).
- `checkIn` / `checkOut`: `YYYY-MM-DD`. Check-out must be after check-in, the stay is at most 30
  nights, and check-in must not be in the past (1 day of slack for time zones).
- `searchId`: optional client-generated id (8–64 chars, `[A-Za-z0-9_-]`), used to cancel the search.
  The server generates one if it is missing.
- `simulate`: optional, development only. Forces a mock supplier behaviour (see below).

Responses:

| Status | Body |
| ------ | ---- |
| 200 | `{ searchId, status: "found", bestOffer: { hotelId, name, price, supplier }, suppliers: [...] }` |
| 200 | `{ searchId, status: "no_results", message: "No hotels found", suppliers: [...] }` |
| 400 | `{ error: { code: "VALIDATION_ERROR", message, details: { field: message } } }` |
| 409 | `DUPLICATE_SEARCH`: the `searchId` was already used |
| 499 | `CANCELLED`: the search was cancelled while this request was waiting |
| 502 | `ALL_SUPPLIERS_FAILED`, with `details` holding the status of each supplier |
| 503 | `UNAVAILABLE`: cannot reach Temporal |
| 504 | `TIMEOUT`: the workflow exceeded its 30s execution timeout |

`suppliers` is `[{ supplier: "A", status: "ok" | "empty" | "error" | "timeout", hotelCount, error? }, ...]`.
`price` is the **total for the stay in USD**.

### `POST /api/search-hotels/:searchId/cancel`

Returns `202 { searchId, cancelled: true }` if the search was running and is now cancelled, and
`404` if no search with that id is running.

### `GET /api/health`

Returns `{ ok: true }`.

## Mock supplier APIs

`GET /supplierA/hotels` and `GET /supplierB/hotels` take the query parameters `city`, `checkIn` and
`checkOut`, plus an optional `behavior`. They respond with
`{ supplier, hotels: [{ hotelId, name, price }] }`.

Both suppliers sell the same hotel catalogue ([catalog.ts](backend/src/suppliers/catalog.ts)) but price it
differently: each applies its own deterministic adjustment of −12% to +12% per hotel, multiplied by the
number of nights. So either supplier can be cheaper depending on the city.

| `behavior` | Simulates |
| ---------- | --------- |
| `normal`   | answers in 50–300 ms |
| `delay`    | answers in 1.5–3 s (inside the 5 s budget) |
| `timeout`  | answers after 10 s, so the workflow cancels it at 5 s |
| `empty`    | `hotels: []` |
| `error`    | HTTP 500 |
| `flaky`    | HTTP 500 on the first 2 calls of a search (keyed by the `x-request-id` header the activity sends, which is the workflow id), then succeeds |
| `random`   | weighted pick: normal 45%, delay 20%, timeout 10%, empty 10%, error 10%, flaky 5% |

The behaviour comes from, in order: the `behavior` query parameter (the UI's "Simulate" panel or the
API's `simulate` field), then `SUPPLIER_A_BEHAVIOR` / `SUPPLIER_B_BEHAVIOR`, then `normal`. For a
demo with unpredictable suppliers, run the server with `SUPPLIER_A_BEHAVIOR=random SUPPLIER_B_BEHAVIOR=random`.

## Tests

```bash
npm test
```

| Suite | Tests | What it covers |
| ----- | ----: | -------------- |
| `backend/test/workflow.test.ts`        | 18 | **Every scenario in the brief**, run against a real local Temporal server with stubbed supplier activities |
| `backend/test/e2e.test.ts`             | 8  | Full path: HTTP API → Temporal → real activities → mock supplier HTTP endpoints |
| `backend/test/api.test.ts`             | 19 | Validation, HTTP status mapping, cancel endpoint, cancel on client disconnect |
| `backend/test/activities.test.ts`      | 9  | Activity: retryable vs non-retryable errors, payload checks, heartbeats, aborting HTTP on cancel |
| `backend/test/mock-suppliers.test.ts`  | 13 | Each mock behaviour, pricing, unknown city |
| `backend/test/select-cheapest.test.ts` | 9  | Cheapest selection and tie-breaking (pure function) |
| `backend/test/validation.test.ts`      | 9  | Input validation |
| `backend/test/service.test.ts`         | 7  | Mapping Temporal errors to API errors |
| `frontend/src/App.test.tsx`            | 8  | Form, loading state, result, "No hotels found", errors, cancel, simulate |

The Jest `globalSetup` starts **one** Temporal dev server for the whole backend run and bundles the
workflow code once. The workflow and e2e tests share them. The first run downloads the Temporal binary
(it is cached afterwards). A full backend run takes about 45 s; most of that is the scenarios that wait
the real 5-second deadline.

### Brief scenarios and the tests that cover them

| Scenario | Expected | Test (`backend/test/workflow.test.ts` unless noted) |
| -------- | -------- | ---- |
| Supplier A cheaper | Return A's result | `Supplier A cheaper → returns A's result` |
| Supplier B cheaper | Return B's result | `Supplier B cheaper → returns B's result` |
| Both return same rate | Pick deterministically (A) | `Both return the same rate → picks Supplier A deterministically` (and `select-cheapest.test.ts`) |
| A fails, B succeeds | Return B's result | `Supplier A fails, B succeeds → returns B's result`; e2e `uses Supplier B when Supplier A returns HTTP 500` |
| Both fail | Return error | `Both fail → returns an error (AllSuppliersFailed)`; e2e `returns 502 when both suppliers fail` |
| One returns empty | Use available result | `One returns empty → uses the available result` |
| Both return empty | "No hotels found" | `Both return empty → "No hotels found"`; e2e equivalents |
| One supplier takes >5s | Cancel slow activity, use the other | `One supplier takes >5s → its activity is cancelled and the other result is used`: asserts the result comes from the fast supplier, the elapsed time is about 5 s (not 30 s), and the slow activity received a server cancellation. e2e: `skips a supplier that takes longer than 5s` |
| A fails 2× then succeeds | Succeeds within retry policy | `Supplier A fails 2x before success → still succeeds within the retry policy` (3 attempts); also `fails 3x → retry policy exhausted, B is used`; e2e `recovers from a supplier that fails twice` |
| User cancels mid-way | Workflow stops gracefully | `User cancels mid-way → …`: both activities are cancelled, the workflow status is `CANCELLED` and the result is a `CancelledFailure`. e2e: `cancels a running search via the cancel endpoint` (HTTP 499 and workflow `CANCELLED`); `api.test.ts`: `cancels the search when the client disconnects`; `App.test.tsx`: `lets the user cancel a running search` |

The coverage report (`npm run test:coverage`) shows `workflows/search-hotels.ts` as mostly uncovered.
This is an artefact: workflow code runs inside Temporal's isolated, webpack-bundled sandbox, which
Istanbul does not instrument. The 18 workflow tests and 8 e2e tests do execute it.

## Project structure

```
backend/
  src/
    activities/index.ts        fetchSupplierHotels: HTTP call, heartbeats, error classification
    workflows/search-hotels.ts searchHotelsWorkflow: parallel calls, deadline, selection, cancellation
    shared/                    types, select-cheapest, validation (pure; safe inside the workflow sandbox)
    search/service.ts          Temporal client wrapper; maps Temporal errors to API errors
    api/app.ts                 Express routes (/api/search-hotels, cancel, health)
    suppliers/                 mock supplier router + hotel catalogue
    server.ts                  starts API + mock suppliers
    worker.ts                  starts the Temporal worker
  scripts/temporal-dev-server.ts  local Temporal server with no CLI or Docker
  test/                        Jest suites + global setup (shared Temporal server)
frontend/
  src/App.tsx                  search flow, loading/cancel/result/error states
  src/components/              SearchForm, SupplierList
  src/api.ts                   API client (friendly error messages, cancel)
```

## Configuration

See [.env.example](.env.example). All variables are optional:

| Variable | Default | |
| -------- | ------- | - |
| `PORT` | `3001` | API + mock suppliers port |
| `TEMPORAL_ADDRESS` | `localhost:7233` | |
| `TEMPORAL_NAMESPACE` | `default` | |
| `TEMPORAL_TASK_QUEUE` | `hotel-search` | |
| `SUPPLIER_BASE_URL` | `http://localhost:$PORT` | where the activities send supplier requests |
| `SUPPLIER_A_BEHAVIOR`, `SUPPLIER_B_BEHAVIOR` | `normal` | default mock behaviour |
| `ALLOW_SIMULATION` | `true` (`false` when `NODE_ENV=production`) | accept the `simulate` request field |
| `BACKEND_URL` (frontend) | `http://localhost:3001` | Vite proxy target |

## Assumptions and known limitations

**Assumptions**

- "Best rate" means the single cheapest hotel across both suppliers for the city and dates. The API
  returns that one offer plus a status for each supplier, not a full ranked list.
- `price` is the total for the stay in USD. Both suppliers use the same currency, so there is no
  currency conversion.
- The 5-second limit is a per-supplier budget that includes retries. A supplier that is slow on every
  attempt is skipped at 5 s, rather than being given 5 s per attempt.
- If one supplier returns an empty list and the other fails, the result is "No hotels found", not an
  error, because one supplier did answer.
- On a price tie, Supplier A wins. Prices are compared in cents to avoid floating-point noise.

**Limitations**

- **Synchronous API.** `POST /api/search-hotels` holds the HTTP request open until the workflow
  finishes (at most about 5 s by design, with a 30 s execution timeout as a backstop). For longer
  workflows the usual pattern is start → poll, or Server-Sent Events, keyed by the workflow id.
- **Cancellation timing.** The workflow cancels with `TRY_CANCEL`, so it moves on immediately. The
  activity learns of the cancellation on its next heartbeat (throttled by Temporal to about 1.6 s) and
  then aborts its HTTP request. So a skipped supplier may see the connection close up to about 2 s
  after the workflow has already answered.
- The **mock suppliers run in the API process** to keep the setup to one server. They sit behind their
  own router, and the worker reaches them over HTTP through `SUPPLIER_BASE_URL`, so they can be moved
  to a separate service without code changes.
- The `flaky` behaviour keeps its attempt counter in memory, so it is per server process.
- The bundled Temporal dev server is **in-memory**: workflow history is lost when it stops. Use
  `temporal server start-dev --db-filename temporal.db` or a real cluster to keep it.
- 499 ("client closed request") is a non-standard status code, used for cancelled searches.
- There is no authentication, rate limiting or caching of supplier responses. The `simulate`
  test hook is disabled when `NODE_ENV=production`.
- The hotel catalogue is static demo data for 10 cities.
- On Windows, if `npm run dev` is killed abruptly rather than stopped with Ctrl+C, the Temporal binary
  (`temporal-sdk-typescript-*.exe`) can keep running and hold port 7233. Stop it in Task Manager.
