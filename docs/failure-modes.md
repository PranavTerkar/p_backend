# DevFlow — Failure Modes & Delivery Guarantees

## Delivery guarantee

> **At-least-once delivery.** An event may be delivered more than once. We
> do not promise exactly-once delivery.

### Why not exactly-once

A worker can successfully send the HTTP request and crash before recording
the successful result:

```text
Worker
  |
  | POST webhook
  v
Customer
  |
  | 200 OK
  v
Worker
  |
  X CRASH
```

DevFlow has no way to distinguish "the request never arrived" from "the
request arrived and we crashed before recording it" — so it must retry, and
retrying can duplicate a successful call. Guaranteeing exactly-once here
would require a distributed transaction across our database and the
customer's HTTP server, which we do not control. We do not pretend this
problem disappears by adding more database writes.

**Consequence:** DevFlow exposes stable event and delivery IDs
(`X-DevFlow-Event-ID`, see [api.md](api.md)) so customers can implement
idempotent webhook handlers, and this duplicate-delivery behavior is
documented as expected, not a bug.

## Critical failure scenario: worker crashes after a successful webhook

```text
Worker
   |
   | POST
   v
Customer
   |
   | 200
   v
Worker
   |
   X CRASH
```

Walkthrough:

1. The database still shows the delivery as `PROCESSING` — the worker never
   got to write `SUCCESS`.
2. The delivery's 60-second lease (`next_attempt_at`) runs out.
3. Another worker claims it, and records the lost attempt as `UNKNOWN`.
4. That worker cannot know the previous attempt actually succeeded, so it
   sends the webhook again.
5. **Result: the customer receives a duplicate webhook.**

This is expected and accepted under at-least-once delivery, not a defect to
be engineered away. It follows that:

- DevFlow must expose stable event/delivery IDs.
- Customers must implement idempotent webhook handlers.
- DevFlow must document duplicate-delivery behavior clearly (in
  customer-facing docs, not just internally).

## Retry policy

```text
Attempt 1 -> immediately
Attempt 2 -> 5 seconds
Attempt 3 -> 30 seconds
Attempt 4 -> 5 minutes
Attempt 5 -> 30 minutes
Still failing -> DLQ
```

Each wait gets up to 10% extra at random, so deliveries that failed together do
not all return at the same moment. The rules live in `src/utils/retryPolicy.js`.

These are initial product decisions and are expected to change once we have
real latency/failure data — see [decisions.md](decisions.md) (ADR-007).

### Retryable failures

```text
408, 429, any 5xx
network timeout
connection or DNS failure
```

### Non-retryable failures

```text
any other 4xx
any 3xx (redirects are never followed)
a host that resolves to a private address
```

These indicate the request itself is malformed or rejected in a way a retry
cannot fix (bad payload, auth failure, endpoint gone) — the delivery is
marked `FAILED` and does not enter the retry cycle at all.

### 429 special handling

If the endpoint returns `Retry-After` and the value is within a sane bound
(we cap it — see below — rather than trusting it unconditionally), that
value overrides the default backoff tier for the next attempt. An
unreasonable `Retry-After` (e.g. days) is clamped to the maximum retry tier
(30 minutes) so one endpoint's misconfiguration cannot pin a delivery slot
indefinitely.

### Request timeout

Webhook HTTP calls time out after 10 seconds by default (`WEBHOOK_TIMEOUT_MS`).
This bounds how long a single worker can be occupied by one slow endpoint,
which matters directly for the next section.

### Permanently unavailable endpoints

An endpoint that reaches DLQ on N consecutive deliveries (default: 5) is
automatically transitioned to `DISABLED` (see the `endpoints.status` field
in [database.md](database.md)), and an audit log entry
(`endpoint.auto_disabled`) is recorded. Disabling stops new deliveries from
being queued against it until the customer investigates and re-enables it.
This avoids silently burning worker capacity and retry budget against an
endpoint that is unlikely to ever succeed.

### Preventing one tenant from exhausting workers

Two layers. Auto-disable is built; delivery-level rate limits are **not built
yet**, so for now one slow endpoint can take up every slot of a worker:

- **Delivery-level rate limits** per tenant and per endpoint (section 15 of
  the original scope notes: e.g. 100 req/sec per endpoint) cap how fast any
  one endpoint's deliveries are dispatched, independent of how many events
  that tenant sends.
- **Auto-disable on repeated DLQ** (above) removes a permanently broken
  endpoint from contention entirely rather than letting it keep consuming
  retry slots.

Worker pool fairness beyond these two mechanisms (e.g. weighted
per-tenant queues) is not required for v1 given the multi-tenant scale
targeted, but is flagged here as the next lever if a single tenant's traffic
pattern proves this insufficient in practice.

## Kafka consumer failure

Covered in [architecture.md](architecture.md): a crashed consumer triggers a
group rebalance; because offsets commit only after a delivery record is
durably created, the event is re-read after rebalance rather than lost —
consistent with the at-least-once guarantee above.

## Redis unavailability

Covered in [architecture.md](architecture.md): rate limiting and idempotency
checks fail closed (reject the request) since they back documented
guarantees; coordination locks degrade gracefully since they are a
best-effort optimization, not a correctness mechanism.
