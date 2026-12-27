# DevFlow — Architecture

## High-level architecture

```mermaid
flowchart LR
  app[Your app] -->|"POST /v1/events"| api[API]
  dash[Dashboard] --> api
  api -->|"1. save"| pg[(PostgreSQL)]
  api -->|"2. publish"| kafka[[Kafka]]
  api -.->|"rate limits"| redis[(Redis)]
  subgraph worker[Worker]
    consumer[Consumer]
    sender[Sender]
  end
  kafka -->|"3. event id"| consumer
  consumer -->|"4. one delivery per endpoint"| pg
  pg -->|"5. claim due deliveries"| sender
  sender -->|"6. signed POST, retried"| hook[Customer endpoint]
```

The API and the worker are separate processes. If publishing fails, the event is
already saved, and a sweeper in the API publishes it once Kafka is back.

PostgreSQL is the source of truth for durable business state. Redis is not —
if Redis disappears, the system must be able to recover using only
PostgreSQL (see below for what stops working while it is down).

## Responsibility of each technology

### PostgreSQL

Owns all durable business state: users, organizations, API key metadata,
endpoints, events, deliveries, delivery attempts, retry state and audit
records. See [database.md](database.md) for schema, indexing,
and scaling questions.

### Kafka — event backbone

Responsibilities:

- distribute accepted events
- decouple ingestion from processing
- retain events for a defined period
- provide partition-based scalability
- let further consumers (analytics, audit) be added without touching the API

The delivery consumer is the only one today. Kafka answers **"what events
happened?"**. It is not the retry queue: that is PostgreSQL.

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

### PostgreSQL as the delivery queue

The original design used SQS. [decisions.md](decisions.md), ADR-002, explains
why it was dropped.

- **Claiming.** The worker takes due rows from `deliveries` with
  `FOR UPDATE SKIP LOCKED`, behind an advisory lock, so that all workers together
  respect the limit of 3 sends per endpoint. Nothing is locked while sending.
- **Crashes.** A claimed delivery has a 60-second lease. If the worker dies, the
  delivery becomes due again when the lease runs out.
- **Retries.** A failed delivery gets a later `next_attempt_at`. After the fifth
  attempt its status becomes `DLQ`.
- **Duplicates.** Expected. A worker can die after the customer received the
  webhook but before recording it, see [failure-modes.md](failure-modes.md).

### Redis — fast, temporary coordination

Holds the counters for rate limits and a cache for idempotency lookups. Redis
must never hold the only copy of important business data.

**Keys.**

- `ratelimit:{what}:{window}`: how often an API key, email or IP address was used
  in the current window. Expires with the window. Emails are hashed. The limits
  are listed in [api.md](api.md).
- `idempotency:{organization_id}:{idempotency_key}`: the resulting event id, kept
  for 24 hours. The key itself never expires, because the unique index in
  PostgreSQL still knows it.

**If Redis is unavailable:**

- **Rate limiting fails closed** (`503`). Letting everything through would remove
  the protection it exists for. That covers sending events, logging in and
  signing up.
- **Idempotency keeps working.** Redis only saves a database round trip. The
  unique index in PostgreSQL is what prevents duplicates.
