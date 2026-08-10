# DevFlow — Sprint 1: Product, Architecture & Data Model

## Sprint Goal

Lock down the product requirements, high-level architecture, event lifecycle, failure semantics, and initial database model before writing production code.

### Sprint outcome

At the end of Sprint 1, we should be able to answer:

1. What exactly does DevFlow do?
2. Who is the customer?
3. What is the request/event lifecycle?
4. Why are Kafka, SQS, Redis, and PostgreSQL all used?
5. What guarantees does DevFlow provide?
6. What happens when each major component fails?
7. What data must be durable?
8. What is the database schema?
9. What are the important APIs?
10. What is explicitly out of scope for v1?

---

# 1. Product Definition

## Product

DevFlow is a developer platform for reliable event/webhook delivery and API performance monitoring.

A customer sends an event to DevFlow.

DevFlow:

- accepts the event
- validates and records it
- publishes it to the event pipeline
- determines which customer endpoints should receive it
- delivers it asynchronously
- retries transient failures
- moves permanently failed deliveries to a DLQ
- allows customers to inspect delivery history
- allows customers to replay failed events
- signs outgoing webhooks
- provides API performance metrics

## Core product promise

> Send us your events. We will reliably deliver them and show you exactly what happened.

---

# 2. Target Customer

Primary customer:

- backend developers
- startups
- SaaS companies
- engineering teams building webhook integrations
- teams that currently maintain their own webhook infrastructure

Typical customer problem:

```text
Application
    |
    +--> Webhook endpoint
    |
    +--> Retry logic
    |
    +--> Failure tracking
    |
    +--> Replay
    |
    +--> Signing
    |
    +--> Monitoring
    |
    +--> Rate limiting
```

DevFlow replaces much of this infrastructure.

---

# 3. Core User Journey

## Setup

```text
Sign up
   |
Create organization
   |
Create API key
   |
Create webhook endpoint
   |
Configure event types
```

## Sending an event

```text
Customer application
        |
        | POST /events
        v
DevFlow API
        |
        | 202 Accepted
        v
Customer continues working
```

DevFlow handles delivery asynchronously.

## Delivery

```text
Event
  |
Kafka
  |
Delivery Consumer
  |
SQS
  |
Delivery Worker
  |
Customer Endpoint
```

## Failure

```text
Customer Endpoint
       |
      500
       |
       v
Retry Scheduler
       |
       v
SQS
       |
       v
Worker
```

After the retry limit:

```text
Delivery
   |
   v
Dead Letter Queue
```

The customer can then replay the event manually.

---

# 4. Product Scope — Sprint 1

## In scope

- multi-tenant organizations
- API keys
- event ingestion
- webhook endpoints
- event types
- asynchronous delivery
- retries
- dead-letter handling
- idempotency
- rate limiting
- webhook signatures
- delivery history
- replay
- API performance metrics
- basic observability

## Out of scope

Do NOT build these yet:

- billing
- subscriptions
- Kubernetes
- multi-region deployment
- custom domains
- advanced RBAC
- SSO/SAML
- marketplace
- mobile application
- AI features
- complex workflow automation
- customer-specific Kafka clusters

---

# 5. High-Level Architecture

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

Redis:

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

PostgreSQL remains the source of truth for durable business state.

Redis is NOT the source of truth.

---

# 6. Responsibility of Each Technology

## PostgreSQL

Durable business state.

Owns:

- users
- organizations
- API keys metadata
- endpoints
- events
- deliveries
- delivery attempts
- retry state
- audit records
- usage records

If Redis disappears, the system should be able to recover from PostgreSQL.

---

## Kafka

Event backbone.

Responsibilities:

- distribute accepted events
- decouple ingestion from processing
- allow multiple independent consumers
- retain events for a defined period
- support consumer groups
- provide partition-based scalability

Potential consumers:

```text
Kafka
 |
 +-- Delivery Consumer
 |
 +-- Analytics Consumer
 |
 +-- Audit Consumer
```

Kafka is not the webhook retry queue.

---

## SQS

Work queue for delivery execution.

Responsibilities:

- distribute delivery jobs
- absorb bursts
- control worker concurrency
- provide visibility timeout
- support delayed/retry processing
- integrate with DLQ behavior

Kafka answers:

> What events happened?

SQS answers:

> What delivery work needs to be executed?

---

## Redis

Fast, temporary coordination.

Responsibilities:

- distributed rate limiting
- idempotency lookups
- short-lived locks
- temporary counters
- fast cache where useful

Redis should not contain the only copy of important business data.

---

# 7. Event Model

An event represents something the customer wants DevFlow to deliver.

Example:

```json
{
  "id": "evt_123",
  "type": "payment.completed",
  "tenantId": "org_123",
  "timestamp": "2026-08-10T12:00:00Z",
  "data": {
    "paymentId": "pay_123",
    "amount": 4999
  }
}
```

Important properties:

- globally unique event ID
- tenant ownership
- event type
- creation timestamp
- payload
- immutable after creation

Events should not be modified after ingestion.

---

# 8. Delivery Model

One event can create multiple deliveries.

Example:

```text
event_123
    |
    +---- endpoint_A
    |
    +---- endpoint_B
    |
    +---- endpoint_C
```

Therefore:

```text
Event != Delivery
```

An event represents what happened.

A delivery represents DevFlow attempting to send that event to one endpoint.

---

# 9. Delivery State Machine

Initial state machine:

```text
PENDING
   |
   v
QUEUED
   |
   v
PROCESSING
   |
   +--------------------+
   |                    |
   v                    v
SUCCESS               FAILED
                        |
                        v
                     RETRYING
                        |
                +-------+-------+
                |               |
                v               v
             SUCCESS          FAILED
                                 |
                                 v
                                DLQ
```

Potential terminal states:

```text
SUCCESS
DLQ
CANCELLED
```

The exact state transitions must be documented before implementation.

---

# 10. Delivery Attempts

A delivery can have multiple attempts.

Example:

```text
Delivery: del_123

Attempt 1 -> HTTP 500 -> 143ms
Attempt 2 -> HTTP 502 -> 201ms
Attempt 3 -> HTTP 200 -> 182ms
```

Do not overwrite attempt history.

Each attempt should be an immutable record.

This gives us:

- debugging
- auditability
- latency analysis
- retry analysis
- customer visibility

---

# 11. Retry Policy

Initial policy:

```text
Attempt 1 -> immediately
Attempt 2 -> 5 seconds
Attempt 3 -> 30 seconds
Attempt 4 -> 5 minutes
Attempt 5 -> 30 minutes
Attempt 6 -> DLQ
```

These values are initial product decisions, not permanent requirements.

## Retryable failures

Generally:

```text
408
429
500
502
503
504
network timeout
connection failure
```

## Non-retryable failures

Generally:

```text
400
401
403
404
422
```

Special handling:

```text
429
```

Respect `Retry-After` when valid and safe to do so.

---

# 12. Delivery Guarantees

Initial guarantee:

> At-least-once delivery.

This means:

```text
An event may be delivered more than once.
```

We do NOT promise exactly-once delivery.

Reason:

A worker can successfully send the HTTP request and crash before recording the successful result.

Example:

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

DevFlow may retry.

Therefore customers must make webhook handlers idempotent.

DevFlow should provide an event/delivery ID to help customers implement this.

---

# 13. Idempotency

Customer ingestion API supports:

```text
Idempotency-Key
```

Example:

```text
Request 1:
Idempotency-Key = abc123

Request 2:
Idempotency-Key = abc123
```

The second request should not create a second logical event.

Need to define:

- scope of an idempotency key
- TTL
- behavior after expiration
- behavior when the first request is still processing
- behavior when payload differs for the same key

Recommended initial scope:

```text
tenant + idempotency key
```

If the same key is reused with a different payload, treat it as an error.

---

# 14. Webhook Signing

Every outgoing webhook should include:

```text
X-DevFlow-Event-ID
X-DevFlow-Timestamp
X-DevFlow-Signature
```

Signing concept:

```text
signature =
HMAC(
    secret,
    timestamp + "." + raw_payload
)
```

Security requirements:

- secrets are never returned after initial creation
- support secret rotation
- timestamp validation prevents old payload replay
- signatures must be compared safely
- raw payload must be used for signature verification

---

# 15. Rate Limiting

Rate limits exist at multiple levels.

## API level

```text
API key
tenant
IP
```

## Delivery level

```text
tenant
endpoint
```

Reason:

A customer with a broken or slow endpoint must not consume all available worker capacity.

Initial conceptual model:

```text
Tenant A
  |
  +-- Endpoint A1 -> 100 req/sec
  +-- Endpoint A2 -> 100 req/sec

Tenant B
  |
  +-- Endpoint B1 -> 100 req/sec
```

Exact limits will be determined during implementation/testing.

---

# 16. Tenant Isolation

Every major resource belongs to an organization.

```text
Organization
    |
    +-- API Keys
    +-- Endpoints
    +-- Events
    +-- Deliveries
    +-- Usage
```

No query should be able to access another tenant's data.

Tenant ID should be treated as a first-class architectural concept.

---

# 17. Initial Database Model

## organizations

```text
id
name
created_at
updated_at
```

---

## users

```text
id
email
name
created_at
updated_at
```

---

## organization_members

```text
id
organization_id
user_id
role
created_at
```

---

## api_keys

```text
id
organization_id
name
key_hash
last_used_at
created_at
revoked_at
```

Never store the raw API key.

---

## endpoints

```text
id
organization_id
name
url
status
created_at
updated_at
```

Potential statuses:

```text
ACTIVE
DISABLED
```

---

## endpoint_event_types

```text
id
endpoint_id
event_type
```

Maps endpoints to event types.

---

## endpoint_secrets

```text
id
endpoint_id
secret_hash/encrypted_secret
version
created_at
revoked_at
```

Exact secret storage strategy must be finalized during implementation.

---

## events

```text
id
organization_id
type
payload
created_at
```

Potential additional fields:

```text
source
metadata
idempotency_key
```

---

## deliveries

```text
id
event_id
endpoint_id
status
attempt_count
next_attempt_at
created_at
updated_at
completed_at
```

---

## delivery_attempts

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

Potentially sensitive request/response payload retention must be considered separately.

---

## audit_logs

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

Examples:

```text
endpoint.created
endpoint.deleted
endpoint.secret_rotated
event.replayed
api_key.revoked
```

---

# 18. Important Relationships

```text
Organization
    |
    +---- Users
    |
    +---- API Keys
    |
    +---- Endpoints
    |        |
    |        +---- Event Types
    |        |
    |        +---- Secrets
    |
    +---- Events
             |
             +---- Deliveries
                      |
                      +---- Delivery Attempts
```

---

# 19. Event Lifecycle

The complete intended lifecycle:

```text
1. Customer sends event
           |
           v
2. API authenticates request
           |
           v
3. Rate limit check
           |
           v
4. Idempotency check
           |
           v
5. Validate event
           |
           v
6. Persist event
           |
           v
7. Publish event to Kafka
           |
           v
8. Return 202
           |
           v
9. Delivery consumer receives event
           |
           v
10. Find matching endpoints
           |
           v
11. Create delivery records
           |
           v
12. Submit delivery jobs to SQS
           |
           v
13. Worker consumes job
           |
           v
14. Generate signature
           |
           v
15. Send HTTP request
           |
       +---+---+
       |       |
      2xx    failure
       |       |
       v       v
   SUCCESS   RETRY
                 |
                 v
             SQS again
                 |
                 v
              Worker
                 |
            ... retries ...
                 |
                 v
                DLQ
```

---

# 20. Critical Failure Scenario

## Worker crashes after successful webhook

Scenario:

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

Database still says:

```text
PROCESSING
```

SQS visibility timeout expires.

Message becomes available again.

Another worker processes it.

Result:

```text
Customer receives duplicate webhook
```

This is expected under at-least-once delivery.

Therefore:

- DevFlow must expose stable event IDs
- customers must implement idempotent webhook handlers
- DevFlow should document duplicate delivery behavior

Do NOT pretend this problem disappears by adding more database writes.

---

# 21. Critical Architecture Questions

Before Sprint 2, answer these in writing.

### Kafka

- How many topics?
- What is the partition key?
- What determines partition count?
- What guarantees ordering?
- What happens when a consumer crashes?
- How long are events retained?

### SQS

- What exactly is the message payload?
- What is the visibility timeout?
- How are delayed retries implemented?
- When does a message enter DLQ?
- How is duplicate processing handled?

### Redis

- What keys exist?
- What are their TTLs?
- What happens if Redis is unavailable?
- Which operations can tolerate eventual recovery?
- Which operations must fail closed?

### PostgreSQL

- What is the source of truth?
- Which tables grow fastest?
- Which indexes are required?
- How will delivery history scale?
- What data can eventually be archived?

### Delivery

- What is the maximum request timeout?
- What status codes are retryable?
- How do we handle `Retry-After`?
- How do we handle customer endpoints that are permanently unavailable?
- How do we prevent one tenant from exhausting workers?

---

# 22. API Surface — Initial Draft

Do not implement these yet. This is the initial contract to review.

## Authentication

```text
POST   /v1/api-keys
GET    /v1/api-keys
DELETE /v1/api-keys/:id
```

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

## Events

```text
POST   /v1/events
GET    /v1/events
GET    /v1/events/:id
POST   /v1/events/:id/replay
```

## Deliveries

```text
GET /v1/deliveries
GET /v1/deliveries/:id
GET /v1/deliveries/:id/attempts
```

## Metrics

```text
GET /v1/metrics/overview
GET /v1/metrics/deliveries
GET /v1/metrics/api
```

These routes are intentionally provisional.

---

# 23. Sprint 1 Deliverables

By the end of this sprint, repository documentation should contain:

```text
/docs
    product.md
    architecture.md
    event-lifecycle.md
    failure-modes.md
    database.md
    api.md
    decisions.md
```

## Required diagrams

Create at least:

### Architecture diagram

```text
Customer
   |
API
   |
Kafka
   |
SQS
   |
Workers
   |
Customer
```

### Event lifecycle diagram

```text
Event
 |
Kafka
 |
Delivery
 |
Attempt
 |
Success / Retry / DLQ
```

### Database relationship diagram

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

---

# 24. Architecture Decision Records

Create an ADR for major decisions.

Initial ADRs:

```text
ADR-001: Kafka as event backbone
ADR-002: SQS as delivery work queue
ADR-003: PostgreSQL as durable source of truth
ADR-004: Redis for rate limiting and idempotency
ADR-005: At-least-once delivery
ADR-006: Event vs Delivery data model
ADR-007: Retry policy
```

Each ADR should contain:

```text
Context
Decision
Alternatives
Reasoning
Consequences
```

The point is not documentation for documentation's sake.

The point is learning to defend architectural decisions.

---

# 25. Sprint 1 Definition of Done

Sprint 1 is complete only when:

- [ ] Product scope is frozen
- [ ] Core user journey is documented
- [ ] High-level architecture is documented
- [ ] Kafka responsibility is defined
- [ ] SQS responsibility is defined
- [ ] Redis responsibility is defined
- [ ] PostgreSQL responsibility is defined
- [ ] Event lifecycle is documented
- [ ] Delivery state machine is documented
- [ ] Retry policy is documented
- [ ] At-least-once semantics are accepted
- [ ] Idempotency strategy is documented
- [ ] Webhook signing approach is documented
- [ ] Tenant isolation model is documented
- [ ] Initial database schema is reviewed
- [ ] Initial API contract is reviewed
- [ ] Major failure scenarios are documented
- [ ] ADRs are created for major architectural choices
- [ ] No production implementation has started before these decisions are understood

---

# 26. The Standard We Are Holding

Do not judge Sprint 1 by how much code exists.

Judge it by whether we can explain the system under failure.

For every component, answer:

```text
What does it do?
Why does it exist?
What happens when it fails?
What happens when it is slow?
What happens when it duplicates work?
How does the system recover?
What data must survive a restart?
```

If we cannot answer those questions, the architecture is not finished.
