# DevFlow — Architecture Decision Records

Each ADR captures Context, Decision, Alternatives, Reasoning, and
Consequences for a major Sprint 1 choice. The point of writing these is not
documentation for its own sake — it's being able to defend why the system
looks the way it does.

---

## ADR-001: Kafka as the event backbone

**Context.** Every ingested event may need to reach multiple independent
consumers (delivery, analytics, audit) at different speeds, and ingestion
must not block on any of them.

**Decision.** Use Kafka as the durable event stream that ingestion publishes
to and that delivery/analytics/audit consume from independently, each with
its own consumer group and offset.

**Alternatives considered.**
- *Direct writes to each downstream system from the API.* Rejected — couples
  ingestion latency and availability to every consumer's availability, and
  adding a new consumer means changing the ingestion code path.
- *A single SQS queue instead of Kafka.* Rejected as the event backbone —
  SQS models "one worker takes and removes this job," not "N independent
  consumers each read the same stream." It's the right tool for delivery
  *work distribution*, which is why it still appears downstream (ADR-002),
  but not for a fan-out event log.
- *Postgres LISTEN/NOTIFY or polling a table.* Rejected — no partitioned
  scalability, no consumer-group semantics, and notification delivery isn't
  durable across a subscriber outage.

**Reasoning.** Kafka decouples ingestion from processing: the API's only
downstream dependency at ingest time is "can I publish to Kafka," not "are
all N consumers healthy." Partitioning by `organization_id` (see
[architecture.md](architecture.md)) gives per-tenant ordering without a
global bottleneck, and retention lets a new or recovering consumer catch up
without re-triggering ingestion.

**Consequences.** We take on operating a Kafka cluster (or managed
equivalent) as a dependency of delivery, but not of ingestion.

**Revised December 2026.** The original decision made `POST /v1/events` fail
when Kafka was down. In practice the event was already saved in PostgreSQL by
then, so the customer got an error for an event we held: it stayed stuck if
they didn't retry, and was saved twice if they retried without an
`Idempotency-Key`. Now an event is accepted (`202`) once it is committed to
PostgreSQL. The API still tries to publish it straight away; if that fails, a
background sweeper publishes rows where `published_at IS NULL` once Kafka
recovers. The tradeoffs are that a Kafka outage delays delivery instead of
being visible to the sender, that the age of the oldest unpublished event needs
monitoring, and that events published late can arrive after newer events from
the same tenant.

---

## ADR-002: SQS as the delivery work queue

**Context.** Once an event is known and matching endpoints identified, each
(event, endpoint) pair needs its own independently-retried, independently
rate-limited unit of work — the delivery.

**Decision.** Use SQS as the queue that delivery jobs are submitted to and
that workers pull from, with visibility timeout for at-least-once dispatch
and native delay for short retry tiers.

**Alternatives considered.**
- *Drive retries directly off Kafka consumer offsets (re-consume on
  failure).* Rejected — Kafka doesn't have per-message delay/visibility
  semantics; building retry timing on top of it means reimplementing what
  SQS already provides, and would tie delivery retry state to Kafka
  partition/offset mechanics rather than to the delivery record itself.
- *A custom Postgres-backed job queue (`SELECT ... FOR UPDATE SKIP
  LOCKED`).* Viable in principle, but rejected for v1 — it works, but we'd
  be rebuilding queue primitives (visibility timeout, redrive-to-DLQ,
  burst absorption) that a managed queue already provides, for no clear
  win at this stage.

**Reasoning.** SQS's visibility timeout directly models "a worker is
attempting this, and if it doesn't finish, someone else should try" — which
is exactly the delivery semantics we need. Its native delay plus a redrive
policy give us the first several retry tiers and DLQ transition largely for
free (see [architecture.md](architecture.md) for how the 30-minute tier is
layered on top).

**Consequences.** SQS's 15-minute delay cap means the last retry tier (30
minutes) needs an extra scheduler component rather than being purely
queue-native — a documented seam, not a hidden one. Message payload is
intentionally minimal (an ID, not the event body — ADR-002 pairs with the
"Postgres is source of truth" principle in ADR-003), so every worker pickup
costs one extra DB read; deemed worth it to avoid acting on stale payloads.

**Revised December 2026: PostgreSQL is the queue.** The worker (`worker.js`)
claims due rows from `deliveries` with `SELECT ... FOR UPDATE SKIP LOCKED`, the
option rejected above. Building it showed that SQS would not have removed much:
the 30-minute retry already needed a scheduler polling PostgreSQL, and a delivery
written to PostgreSQL but not yet sent to SQS would have needed a second sweeper
like the one for Kafka. With one table there is nothing to keep in sync, and the
whole project runs locally without AWS.

What SQS would have provided is small: the visibility timeout is a 60-second
lease in `next_attempt_at`, and the DLQ is a status. The cost is that claiming
work adds load to the database we most need to protect, and idle workers poll it
every second. Workers also claim one at a time, behind an advisory lock, so that
together they respect the limit on sends per endpoint. Revisit this when claiming shows up in database load; only
`claimDue` in `deliveryWorkerService.js` would have to change.

---

## ADR-003: PostgreSQL as the durable source of truth

**Context.** Business state (organizations, events, deliveries, attempts,
audit) must survive the loss of any other component and must support
relational queries (per-tenant history, joins across event → delivery →
attempt).

**Decision.** PostgreSQL owns all durable business state. No other
component (Kafka, SQS, Redis) is ever the only copy of something the
product needs to still be true after a restart.

**Alternatives considered.**
- *A document store (e.g. MongoDB).* Rejected — the data model here is
  fundamentally relational (tenant → endpoint → event → delivery →
  attempt, with real foreign-key integrity needs like "an attempt must
  belong to a real delivery"), and we want transactional guarantees for
  things like the idempotency unique-constraint check.
- *Treat Kafka's log as the durable store and avoid a database for events.*
  Rejected — Kafka retention is time-bounded (7 days, ADR-001) and not
  designed for point lookups by ID or tenant-scoped range queries, both of
  which the API and dashboard need indefinitely.

**Reasoning.** Every other component in the system is explicitly allowed to
be lossy or ephemeral relative to Postgres: Kafka retention expires, SQS
messages are transient work markers, Redis is disposable by design (see
ADR-004). Postgres is the one place that must not be.

**Consequences.** Postgres write throughput and table growth
(`delivery_attempts` especially — see [database.md](database.md)) becomes
the long-term scaling concern for the whole system, ahead of Kafka or SQS
throughput. Partitioning and archival strategy for the high-growth tables is
called out explicitly in [database.md](database.md) rather than deferred
silently.

---

## ADR-004: Redis for rate limiting and idempotency

**Context.** Rate limiting and idempotency checks need to be fast (on the
request hot path) and shared across API instances, but the data involved
(counters, short-lived dedup markers) doesn't need to survive a restart the
way business records do.

**Decision.** Use Redis for rate-limit counters, idempotency lookups, and
short-lived coordination locks — never as the sole record of anything
durable.

**Alternatives considered.**
- *Do rate limiting/idempotency checks directly against Postgres.* Rejected
  as the primary mechanism — Postgres unique constraints already back
  idempotency correctness (see ADR-003/[database.md](database.md)) as a
  safety net, but using Postgres for every rate-limit counter increment
  would put high-frequency, low-value writes on the same database that
  needs to scale for durable business data.
- *In-process (per-instance) counters.* Rejected — rate limits must be
  correct across all API instances, not per-instance; an in-process counter
  lets a client bypass the limit by having requests land on different
  instances.

**Reasoning.** Redis's strength (fast, shared, ephemeral) matches exactly
what rate limiting and idempotency pre-checks need, and its weakness
(no durability guarantee) is acceptable *because* Postgres backs the one
thing (idempotency) that has a correctness requirement, not just a
performance one (see [database.md](database.md)'s unique index).

**Consequences.** We must explicitly define fail-closed vs. fail-open
behavior per Redis-backed feature when Redis is unavailable — done in
[architecture.md](architecture.md) — rather than leaving it implicit, since
"Redis down" is now a real degraded-mode state the system must handle, not
just an edge case.

---

## ADR-005: At-least-once delivery

**Context.** A delivery worker can crash between successfully calling a
customer's webhook and recording that success. We must decide, upfront,
whether to promise exactly-once delivery.

**Decision.** DevFlow guarantees at-least-once delivery. Duplicate webhook
deliveries are possible and are documented as expected customer-facing
behavior, not a defect.

**Alternatives considered.**
- *Promise exactly-once.* Rejected — would require a distributed
  transaction spanning our database and the customer's HTTP server, which
  we do not control and cannot make atomic. Any claimed "exactly-once"
  solution here would be false marketing, not an engineering achievement.
- *At-most-once (never retry on ambiguous failure).* Rejected — this
  silently drops events on any ambiguous failure (timeout, crash), which is
  worse for a product whose entire value proposition is *reliable*
  delivery.

**Reasoning.** Between "might duplicate" and "might silently drop," might-
duplicate is the only option compatible with "reliably deliver" as the
product promise (see [product.md](product.md)). The failure mode is fully
described in [failure-modes.md](failure-modes.md) rather than hidden.

**Consequences.** Every customer webhook handler must be written to be
idempotent — this is a requirement we push onto the customer, and we commit
to making it easy to satisfy (stable event/delivery IDs on every request,
per [api.md](api.md)) rather than just asserting it as their problem.

---

## ADR-006: Event vs. Delivery as separate concepts

**Context.** One event can be relevant to multiple endpoints, and each
endpoint's success/failure/retry history is independent of the others.

**Decision.** Model `events` and `deliveries` as separate entities: an event
represents *what happened* (immutable, one row); a delivery represents *one
attempt to route that event to one endpoint* (its own state machine, one row
per matching endpoint).

**Alternatives considered.**
- *A single table with delivery status embedded per event, fanned out
  logically at query time.* Rejected — status, retry count, and attempt
  history are inherently per-endpoint, not per-event; cramming N endpoints'
  worth of state onto one event row means either repeated columns per
  endpoint (doesn't scale with endpoint count) or a status that's ambiguous
  across endpoints (event is "succeeded" for endpoint A but "retrying" for
  endpoint B — which does the row say?).

**Reasoning.** Keeping the event immutable and separate from delivery state
also protects the "events are immutable after creation" guarantee in
[event-lifecycle.md](event-lifecycle.md) — delivery outcomes change
constantly; the event they originated from never should.

**Consequences.** Every event fan-out multiplies write volume by matching-
endpoint count in `deliveries` (and further in `delivery_attempts`) — this
is the direct cause of `delivery_attempts` being the fastest-growing table
called out in [database.md](database.md), and is an accepted, well-
understood cost of the model rather than a surprise.

---

## ADR-007: Retry policy (5 attempts with backoff, then DLQ)

**Context.** Transient endpoint failures (network blips, brief 5xx) should
be retried; permanent failures shouldn't consume retry budget forever.

**Decision.** Five attempts (immediately, then after 5s, 30s, 5m and 30m), then DLQ,
with the retryable/non-retryable status code split documented in
[failure-modes.md](failure-modes.md), and `Retry-After` respected within a
capped bound for 429s.

**Alternatives considered.**
- *Unlimited retries with capped max backoff.* Rejected — an endpoint that
  is permanently broken would retry forever, quietly consuming worker
  capacity and retry-queue space indefinitely; a hard DLQ boundary forces
  visibility and customer action.
- *Fixed-interval retries (no backoff).* Rejected — hammering a struggling
  endpoint at a constant interval makes recovery less likely, not more;
  increasing backoff gives a failing endpoint room to recover before the
  next attempt.

**Reasoning.** The specific tier values (5s/30s/5m/30m) are a starting
guess, not derived from production data we don't have yet — explicitly
labeled as such in [failure-modes.md](failure-modes.md) so they aren't
mistaken for a load-tested constant.

**Consequences.** These values *will* change once we have real latency and
failure-rate data; anything that hardcodes them as configuration (rather
than, say, a business rule baked into code in multiple places) will make
that later change cheap. That's a note for implementation, not something
this ADR enforces on its own.

---

## Summary

| ADR | Decision |
|---|---|
| ADR-001 | Kafka as event backbone |
| ADR-002 | Delivery work queue: SQS, revised to PostgreSQL |
| ADR-003 | PostgreSQL as durable source of truth |
| ADR-004 | Redis for rate limiting and idempotency |
| ADR-005 | At-least-once delivery |
| ADR-006 | Event vs. Delivery as separate concepts |
| ADR-007 | Retry policy (5 attempts with backoff, then DLQ) |
