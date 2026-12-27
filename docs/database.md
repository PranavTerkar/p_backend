# DevFlow — Database

PostgreSQL is the durable source of truth for all business state. Redis
(see [architecture.md](architecture.md)) is a fast, disposable coordination
layer only — if it disappears, the system recovers using PostgreSQL alone,
with rate limiting and idempotency temporarily degraded.

## Entity-relationship overview

```text
Organization
    |
    +---- Users (via organization_members)
    |
    +---- API Keys
    |
    +---- Endpoints
    |        |
    |        +---- Endpoint Event Types
    |        |
    |        +---- Endpoint Secrets
    |
    +---- Events
             |
             +---- Deliveries
                      |
                      +---- Delivery Attempts
```

```text
Organization
 |
 +-- Endpoint
 |     |
 |     +-- Delivery
 |
 +-- Event
       |
       +-- Delivery
             |
             +-- Attempt
```

Every major resource belongs to an organization. `organization_id` is a
first-class architectural concept — no query should be able to cross a
tenant boundary. In practice this means every table below carries
`organization_id` (directly, or transitively enforced by a join/FK to a
table that does), and every read/write path filters on it.

## Schema

### organizations

```text
id
name
created_at
updated_at
```

### users

```text
id
email
name
created_at
updated_at
```

### organization_members

Join table between users and organizations, with a role.

```text
id
organization_id
user_id
role
created_at
```

### api_keys

```text
id
organization_id
name
key_hash
last_used_at
created_at
revoked_at
```

The raw API key is never stored — only `key_hash`. It is shown to the
customer exactly once, at creation time.

### endpoints

```text
id
organization_id
name
url
status
created_at
updated_at
deleted_at
```

`status`: `ACTIVE` | `DISABLED`. See [failure-modes.md](failure-modes.md)
for the auto-disable-on-repeated-DLQ behavior that writes this field.

`deleted_at` hides an endpoint without removing it. Deliveries cascade from this
table, so a hard delete would erase delivery history.

### endpoint_event_types

```text
id
endpoint_id
event_type
```

Maps an endpoint to the event types it should receive.

### endpoint_secrets

```text
id
endpoint_id
secret_hash / encrypted_secret
version
created_at
revoked_at
```

Supports rotation: multiple rows can exist per endpoint. Rotating sets the old
secret's `revoked_at` 24 hours ahead, and until then both are valid: deliveries
must be signed with every secret whose `revoked_at` is null or in the future.
Secrets are encrypted with AES-256-GCM using `ENDPOINT_SECRET_KEY`. See
[decisions.md](decisions.md) for the signing approach; the exact
hash-vs-encrypt storage strategy is finalized during implementation since it
depends on whether the raw secret must ever be recovered (encrypted) or only
verified against (hashed) — signing requires the raw secret, so this will be
**encrypted at rest**, not hashed, unlike API keys and passwords.

### events

```text
id
organization_id
type
payload
created_at
idempotency_key
source
metadata
```

Events are immutable after creation (see
[event-lifecycle.md](event-lifecycle.md)) — no `updated_at`, by design.
`idempotency_key` is nullable and, combined with `organization_id`, backs
the idempotency scope described below.

**Idempotency scope:** `organization_id` + `idempotency_key` — enforced with
a unique index. Redis (see [architecture.md](architecture.md)) provides a
fast pre-check; the unique index is the actual correctness guarantee if two
requests race past the Redis check simultaneously. If the same key is
reused with a different type or payload, the request is rejected as an error rather
than silently returning the original event.

### deliveries

```text
id
event_id
endpoint_id
status
attempt_count
next_attempt_at
is_replay
created_at
updated_at
completed_at
```

`status` follows the state machine in
[event-lifecycle.md](event-lifecycle.md). `next_attempt_at` is when a waiting
delivery is due. While one is `PROCESSING` it is the end of the worker's lease.
A unique index on `(event_id, endpoint_id)` for rows that are not replays stops a
repeated Kafka message from creating a second delivery.

### delivery_attempts

```text
id
delivery_id
attempt_number
status
http_status
started_at
completed_at
duration_ms
request_metadata
response_metadata
error
```

Append-only — rows are never updated after `completed_at` is set. This is
what makes attempt history reliable for debugging, auditability, latency
analysis, and customer-facing delivery detail views.

Raw request/response body retention is **not** included in
`request_metadata`/`response_metadata` for v1 — those columns capture
headers, timing, and status only. Storing full payload bodies raises data
retention and potential PII/secret-leakage concerns (e.g. an endpoint
echoing back sensitive data in an error response) that need a dedicated
retention/redaction policy before they're captured; tracked as a follow-up,
not solved by this schema.

### audit_logs

```text
id
organization_id
actor_type
actor_id
action
resource_type
resource_id
metadata
created_at
```

Examples of `action`: `endpoint.created`, `endpoint.deleted`,
`endpoint.secret_rotated`, `endpoint.auto_disabled`, `event.replayed`,
`api_key.revoked`.

## Answering the critical PostgreSQL questions

**What is the source of truth?** PostgreSQL, for every table above. Kafka
and SQS are transport/coordination layers; Redis is disposable. Nothing is
considered durably recorded until it's in PostgreSQL.

**Which tables grow fastest?** `delivery_attempts` fastest (multiple rows
per delivery, multiple deliveries per event), then `deliveries` (one row per
event × matching endpoint), then `events`. `audit_logs` grows steadily but
far more slowly. Capacity planning should assume `delivery_attempts` volume
dominates.

**Which indexes are required?**

- `events`: unique `(organization_id, idempotency_key)` where
  `idempotency_key is not null`; `(organization_id, created_at)` for
  tenant-scoped history queries.
- `deliveries`: `(event_id)`; `(endpoint_id, status)` for per-endpoint
  health/backlog queries; `(endpoint_id, next_attempt_at)` on
  unfinished rows for the worker's due-work scan; `(endpoint_id)` on
  `PROCESSING` rows to count running sends per endpoint; unique `(event_id, endpoint_id)` except replays.
- `delivery_attempts`: `(delivery_id, attempt_number)`.
- `api_keys`: unique `(key_hash)` for auth lookups.
- `organization_members`: `(organization_id, user_id)` unique, and
  `(user_id)` for "which orgs am I in" queries.

**How will delivery history scale?** `deliveries` and `delivery_attempts`
are range-partitioned by `created_at` (e.g. monthly) once volume warrants
it. Partitioning keeps indexes small and lets old partitions be
detached/archived cheaply instead of running a slow row-by-row delete.

**What data can eventually be archived?** `delivery_attempts` and
`audit_logs` beyond a retention window (e.g. 90 days) are the candidates —
both are append-only, immutable, and their value is overwhelmingly for
recent debugging/compliance rather than ongoing product function. Archival
target (cold table vs. object storage export) is an implementation
decision, not a schema decision, and is deferred until real growth data
exists.
