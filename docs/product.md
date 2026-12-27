# DevFlow — Product

## What DevFlow does

DevFlow is a developer platform for reliable event/webhook delivery and API
performance monitoring.

A customer sends an event to DevFlow. DevFlow:

- accepts the event
- validates and records it
- publishes it to the event pipeline
- determines which customer endpoints should receive it
- delivers it asynchronously
- retries transient failures
- moves permanently failed deliveries to a dead-letter queue (DLQ)
- lets customers inspect delivery history
- lets customers replay failed events
- signs outgoing webhooks
- provides API performance metrics

**Core product promise:** Send us your events. We will reliably deliver them
and show you exactly what happened.

## Target customer

Primary customer:

- backend developers
- startups
- SaaS companies
- engineering teams building webhook integrations
- teams currently maintaining their own webhook infrastructure

### The problem we replace

Teams that ship webhooks today end up building the same infrastructure
themselves:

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

DevFlow replaces most of this so product teams don't have to rebuild it.

## Core user journey

### Setup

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

### Sending an event

```text
Customer application
        |
        | POST /v1/events
        v
DevFlow API
        |
        | 202 Accepted
        v
Customer continues working
```

Delivery happens asynchronously — the customer's request is never blocked on
a downstream webhook call.

### Delivery

```text
Event
  |
Kafka
  |
Delivery Consumer
  |
PostgreSQL (delivery queue)
  |
Delivery Worker
  |
Customer Endpoint
```

### Failure and retry

```text
Customer Endpoint
       |
      5xx / timeout
       |
       v
PostgreSQL (due again later)
       |
       v
Worker
```

After the retry limit is exhausted:

```text
Delivery
   |
   v
Dead Letter Queue
```

The customer can inspect the failure and replay the event manually.

## Product scope — v1

### In scope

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

### Explicitly out of scope for v1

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

See [decisions.md](decisions.md) for the reasoning behind the major
architectural choices that support this scope, and
[architecture.md](architecture.md) for how the system is built.
