# DevFlow — API

This is the initial contract for review, per the sprint scope. **Nothing
here is implemented yet** — see [decisions.md](decisions.md) for what has
been decided vs. what is still open.

## Two authentication mechanisms

DevFlow has two distinct actors, and they authenticate differently:

- **Human users** (managing an organization via a dashboard/console) — the
  existing `authService`/`authMiddleware` JWT + bcrypt login flow in this
  repo covers this case: register/login with a password, receive a
  short-lived JWT, send it as `Authorization: Bearer <token>` on
  dashboard-facing requests.
- **Customer applications** (sending events, the `/v1/*` API below) —
  authenticate with an **API key**, per `POST /v1/api-keys` and the
  `api_keys` table in [database.md](database.md). This is the mechanism the
  "Authentication" box in the architecture diagram refers to for the event
  ingestion path.

This split (session/JWT for humans operating the dashboard, API keys for
machine-to-machine event traffic) is a common and reasonable pattern, but it
is **not yet explicitly confirmed** against this sprint's docs — the
existing JWT code predates this design doc and currently protects a
`GET /` users route only, unrelated to the `/v1` surface below. Reconciling
the two (e.g. do org-scoped dashboard endpoints exist yet, does a JWT ever
need an `organization_id` claim for multi-tenant scoping) is follow-up work,
not resolved here.

## Authentication (API keys)

```text
POST   /v1/api-keys
GET    /v1/api-keys
DELETE /v1/api-keys/:id
```

- Keys are shown in full exactly once, at creation (`POST`) — never again.
  Only `key_hash` is stored (see [database.md](database.md)).
- `GET` takes an `organizationId` query parameter and never returns the key
  itself.
- `DELETE` revokes (sets `revoked_at`); it does not hard-delete the row,
  preserving it for audit history.

## Endpoints

```text
POST   /v1/endpoints
GET    /v1/endpoints
GET    /v1/endpoints/:id
PATCH  /v1/endpoints/:id
DELETE /v1/endpoints/:id
POST   /v1/endpoints/:id/test
POST   /v1/endpoints/:id/rotate-secret
```

These are dashboard routes: they use the JWT login, not an API key.

- `POST` takes `organizationId`, `name`, `url` and `eventTypes`; `GET` on the
  collection takes an `organizationId` query parameter; `PATCH` takes any of
  `name`, `url`, `eventTypes` and `status` (`ACTIVE` or `DISABLED`).
- The signing secret is returned only by `POST` and `rotate-secret`.
- `url` must be `https://` and resolve only to public addresses. The delivery
  worker repeats this check when it sends, connects to the address it checked,
  and does not follow redirects, because DNS can change after saving.
- `DELETE` hides the endpoint (sets `deleted_at`) and keeps its delivery
  history.
- `POST /:id/test` sends a synthetic event to validate the endpoint is
  reachable and signature-verifiable before real traffic is routed to it.
- `POST /:id/rotate-secret` creates a new `endpoint_secrets` version without
  invalidating the previous one immediately — see the rotation window
  described in [database.md](database.md).

## Events

```text
POST   /v1/events
GET    /v1/events
GET    /v1/events/:id
POST   /v1/events/:id/replay
```

- `POST /v1/events` accepts an optional `Idempotency-Key` header (see
  [event-lifecycle.md](event-lifecycle.md) and
  [database.md](database.md) for scope/TTL/conflict behavior) and returns
  `202 Accepted` once the event is durably persisted. It is normally already
  published to Kafka by then; if Kafka is unavailable it is published in the
  background once Kafka recovers (see [decisions.md](decisions.md), ADR-001).
- Reusing an `Idempotency-Key` with a different `type` or `payload` returns
  `409`.
- `POST /v1/events/:id/replay` creates new delivery records for the event
  (see [event-lifecycle.md](event-lifecycle.md) — replay does not reset an
  existing DLQ'd delivery in place). It goes to every active endpoint subscribed
  to the type, or only to `endpointId` if the body has one, and returns `409`
  when there is none. Uses the JWT login.
- **Not built yet:** `GET /v1/events/:id`.

## Deliveries

```text
GET /v1/deliveries
GET /v1/deliveries/:id
```

Both use the JWT login and include each delivery's attempts. The list takes an
`organizationId` and optionally an `eventId` or `endpointId`, and returns the 50
newest.

Read-only — deliveries and attempts are only ever created by the system
(directly, or via `/v1/events/:id/replay`), never written to directly
through this surface.

## Metrics (not built yet)

```text
GET /v1/metrics/overview
GET /v1/metrics/deliveries
GET /v1/metrics/api
```

Backed by the analytics consumer's PostgreSQL writes (see
[architecture.md](architecture.md)) — not computed live from
`delivery_attempts` on every request.

## Outgoing webhook contract

Every outgoing webhook DevFlow sends includes:

```text
X-DevFlow-Event-ID
X-DevFlow-Delivery-ID
X-DevFlow-Timestamp
X-DevFlow-Signature
```

```text
signature = "v1=" + hex(HMAC_SHA256(secret, timestamp + "." + raw_payload))
```

The secret is the whole string, including `whsec_`. For 24 hours after a rotation
the header holds two signatures separated by a comma, one per valid secret.

Requirements (see [decisions.md](decisions.md) for rationale):

- endpoint secrets are never returned after initial creation
- secret rotation is supported without a hard cutover
- timestamp validation on the customer's side prevents replay of an old
  captured payload
- signature comparison must be constant-time
- signing/verification must use the exact raw payload bytes, not a
  re-serialized version — re-serialization can silently change byte content
  (key ordering, whitespace) and invalidate an otherwise-correct signature

## Rate limiting (informational, not a route)

| What | Limit | Counted per |
|---|---|---|
| Requests with an API key | 100 a minute | API key |
| Login attempts | 10 in 15 minutes, cleared by a successful login | email |
| Login attempts | 100 in 15 minutes | IP address |
| Sign-ups | 20 an hour | IP address |

Exceeding a limit returns `429` with a `Retry-After` header. If Redis is down,
these requests get `503`, because the limits can't be checked.

The email limit also means that someone who keeps guessing can keep the owner
from logging in for a while. Sessions that are already open aren't affected.

IP limits need `TRUST_PROXY_HOPS` to match the number of proxies in front of the
API. If it is too low, all visitors count as one address.

Sends to a single endpoint are limited too, see
[failure-modes.md](failure-modes.md).

## Explicitly provisional

All routes above are a draft for review, not a locked contract — request
bodies, response shapes, and pagination conventions are intentionally
undefined here and are implementation-time decisions.
