# DevFlow — Architecture

## High-level architecture

```text
                           CUSTOMER
                              |
                              | HTTPS
                              v
                    +--------------------+
                    |    DevFlow API     |
                    |--------------------|
                    | Authentication     |
                    | Validation         |
                    | Rate Limiting      |
                    | Idempotency        |
                    +---------+----------+
                              |
                              | Publish Event
                              v
                    +--------------------+
                    |       Kafka        |
                    |--------------------|
                    | Event Stream       |
                    +---------+----------+
                              |
                +-------------+-------------+
                |                           |
                v                           v
       +----------------+          +----------------+
       | Delivery       |          | Analytics      |
       | Consumer       |          | Consumer       |
       +-------+--------+          +-------+--------+
               |                           |
               v                           v
       +----------------+          +----------------+
       |      SQS       |          |  PostgreSQL    |
       | Delivery Queue |          | Metrics/Data   |
       +-------+--------+          +----------------+
               |
               v
       +----------------+
       | Delivery       |
       | Workers        |
       +-------+--------+
               |
               | HTTPS
               v
       +----------------+
       | Customer       |
       | Webhook        |
       +----------------+
```

```text
                       +----------------+
                       |     Redis      |
                       |----------------|
                       | Rate limits    |
                       | Idempotency    |
                       | Short-lived    |
                       | coordination   |
                       +----------------+
```

PostgreSQL is the source of truth for durable business state. Redis is not —
if Redis disappears, the system must be able to recover using only
PostgreSQL (with rate limiting and idempotency temporarily degraded, see
below).

## Responsibility of each technology

### PostgreSQL

Owns all durable business state: users, organizations, API key metadata,
endpoints, events, deliveries, delivery attempts, retry state, audit
records, usage records. See [database.md](database.md) for schema, indexing,
and scaling questions.

### Kafka — event backbone

Responsibilities:

- distribute accepted events
- decouple ingestion from processing
- allow multiple independent consumers (delivery, analytics, audit)
- retain events for a defined period
- support consumer groups
- provide partition-based scalability

```text
Kafka
 |
 +-- Delivery Consumer
 |
 +-- Analytics Consumer
 |
 +-- Audit Consumer
```

Kafka answers **"what events happened?"**. It is not the webhook retry
queue — retry timing and per-delivery work distribution belong to SQS.

**Topics.** A single topic, `devflow.events.v1`, for v1. One topic keeps
ordering and retention semantics simple while there is only one logical
event stream; we split by event type or by concern (e.g. a dedicated audit
topic) only if a consumer's scaling or retention needs diverge from the
others.

**Partition key.** `organization_id`. All events for a given tenant land on
the same partition, which gives us in-order processing per tenant without
requiring a global order. This also keeps the "noisy tenant" problem
contained to a subset of partitions rather than the whole topic.

**Partition count.** Fixed at topic-creation time (repartitioning later
requires care since it changes key-to-partition mapping). Start at 12
partitions — enough to let the delivery consumer group scale to 12
concurrent consumer instances, comfortably ahead of expected v1 load. Chosen
as a multiple of likely consumer-group sizes so partitions divide evenly
across instances during rebalances.

**Ordering guarantee.** Per-partition order only, which — combined with the
partition key — gives per-tenant ordering. There is no cross-tenant
ordering guarantee, and none is needed.

**Consumer crash behavior.** Kafka detects the dead consumer via session
timeout, triggers a consumer group rebalance, and reassigns its partitions
to remaining group members. Because offsets are committed only after an
event is durably handed off (persisted as a delivery record), a crash
between consume and commit results in the event being re-read after
rebalance — i.e. at-least-once processing, matching the delivery guarantee
in [failure-modes.md](failure-modes.md).

**Retention.** 7 days. Kafka retention is for operational recovery and
consumer replay (e.g. reprocessing after a bug fix), not for long-term
storage or customer-facing history — that is PostgreSQL's job.

### SQS — delivery work queue

> **Replaced in December 2026.** PostgreSQL is the delivery queue, so nothing in
> this section is built, and mentions of SQS elsewhere in this document describe
> the original design. The reasons are in [decisions.md](decisions.md), ADR-002.
> The worker is a separate process, `worker.js`.

Responsibilities:

- distribute delivery jobs
- absorb bursts
- control worker concurrency
- provide visibility timeout
- support delayed/retry processing
- integrate with DLQ behavior

SQS answers **"what delivery work needs to be executed?"**.

**Message payload.** The `delivery_id` (and `attempt_number` about to be
made) only — not the event payload. Workers load current state from
PostgreSQL by ID before acting. This keeps messages small, avoids acting on
stale data if delivery state changed after the message was enqueued (e.g.
cancelled), and keeps Kafka, not SQS, as the place event payloads live in
transit.

**Visibility timeout.** Set to the maximum webhook request timeout (see
[failure-modes.md](failure-modes.md)) plus a safety margin for worker-side
processing: 30 seconds by default. If the worker doesn't delete the message
within that window (success or explicit re-queue), SQS makes it visible
again — which is the mechanism behind the crash scenario documented in
[failure-modes.md](failure-modes.md).

**Delayed retries.** SQS native `DelaySeconds` (max 15 minutes) is used
directly for the first retry tiers (5s, 30s, 5m). The 30-minute tier exceeds
SQS's native delay limit, so it is implemented as: mark the delivery
`RETRYING` with `next_attempt_at` in PostgreSQL, and a scheduler process
polls for due retries and re-enqueues them. This keeps SQS as the execution
queue while PostgreSQL remains authoritative for "when is this next due."

**DLQ entry.** An SQS redrive policy with `maxReceiveCount` aligned to the
retry policy's attempt count (6) moves a message to a dedicated DLQ queue
automatically. A DLQ consumer marks the corresponding delivery `DLQ` in
PostgreSQL and stops further processing.

**Duplicate processing.** Not prevented — expected. At-least-once dequeue
semantics mean the same message can be delivered to two workers (e.g. after
a visibility timeout expiry following a slow-but-successful attempt).
Workers guard against acting twice by checking delivery status before
dispatch (skip if already `SUCCESS`/`DLQ`/`CANCELLED`), but a duplicate
outbound webhook call is still possible in the crash window — see
[failure-modes.md](failure-modes.md) for why this is accepted rather than
engineered away.

### Redis — fast, temporary coordination

Responsibilities:

- distributed rate limiting
- idempotency lookups
- short-lived locks
- temporary counters
- fast cache where useful

Redis must never hold the only copy of important business data.

**Keys.**

- `ratelimit:{scope}:{key}:{window}` — sliding/fixed-window counters for
  API-key, tenant, IP (API level) and tenant+endpoint (delivery level) rate
  limits.
- `idempotency:{organization_id}:{idempotency_key}` — maps an ingestion
  idempotency key to the resulting `event_id` and its processing state
  (`in_progress` / `completed`).
- `lock:delivery:{delivery_id}` — short-lived dispatch lock to reduce (not
  eliminate — SQS is still at-least-once) the odds of two workers dispatching
  the same attempt concurrently.

**TTLs.**

- Rate limit counters: TTL equal to their window (e.g. 1s and 60s buckets).
- Idempotency keys: 24 hours. Long enough to cover realistic client retry
  windows, short enough to bound memory. After expiry, the same key is
  treated as a new event — the "behavior after expiration" question section
  13 asks about.
- Locks: TTL equal to the SQS visibility timeout (30s), so a crashed holder
  never blocks a delivery indefinitely.

**If Redis is unavailable:**

- **Rate limiting fails closed** (requests rejected with 429/503). Failing
  open would remove the exact protection rate limiting exists for — a
  broken tenant endpoint exhausting shared worker capacity (see
  [product.md](product.md) "problem we replace" and section 15 of the
  original sprint notes). A rate-limiting outage is treated as a
  degraded-availability incident, not a silent bypass.
- **Idempotency fails closed** (ingestion requests carrying an
  `Idempotency-Key` are rejected, not silently accepted without dedup).
  Accepting without the ability to dedup risks creating a second logical
  event, which breaks a promise we document explicitly. Requests without an
  idempotency key are unaffected.
- **Locks degrade gracefully.** They are a best-effort optimization, not a
  correctness mechanism — correctness against duplicate dispatch already
  relies on idempotent customer webhook handlers per the at-least-once
  guarantee. Their absence increases duplicate-dispatch likelihood slightly
  but does not violate any stated guarantee.

Which operations can tolerate eventual recovery vs. must fail closed is the
same question in both directions: anything that is only a
throughput/fairness optimization (locks) can degrade; anything that backs a
documented guarantee (rate limiting, dedup) fails closed.
