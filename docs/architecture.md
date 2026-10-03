# Architecture

REAL is a **modular monolith**: one codebase and one database, split into modules with explicit boundaries, deployed as three processes. That is a deliberate choice for the current scale — it keeps transactions simple and deployment cheap — and the boundaries are drawn so a module can later be lifted into its own service without a rewrite.

```
                         ┌──────────────────────── browser ───────────────────────┐
                         │  Next.js pages · TanStack Query · Socket.IO client      │
                         └───────┬───────────────────────┬──────────────┬─────────┘
                    pages, /api  │            WebSocket  │   direct PUT │ GET (CDN)
                                 ▼                       ▼              ▼
                         ┌──────────────┐        ┌──────────────┐   ┌──────────────┐
   reverse proxy (TLS) ─▶│     web      │        │     api      │   │ object store │
                         │  Next.js SSR │──/api─▶│ Express +    │   │ uploads/     │
                         └──────────────┘        │ Socket.IO    │   │ media/ (CDN) │
                                                 └──┬───────┬───┘   │ private/     │
                                          SQL       │       │ jobs  └──────▲───────┘
                                                    ▼       ▼              │
                                             ┌──────────┐ ┌───────┐  ┌─────┴──────┐
                                             │PostgreSQL│ │ Redis │◀─│   worker   │
                                             └──────────┘ └───────┘  │  (BullMQ)  │
                                                                     └────────────┘
```

## Processes

**web** (`apps/web`) renders every page on the server per request and hydrates in the browser. It holds no secrets and makes no authorisation decisions: it only ever calls the API, on its own origin (`/api/*` is proxied to the API). Its middleware sets a per-request Content-Security-Policy and redirects signed-out visitors away from private pages — a convenience, not a security boundary.

**api** (`apps/api`) is the only thing that reads or writes the database on behalf of a person. Each feature is a module under `src/modules/<feature>` with a `*.routes.ts` (declarations) and a `*.service.ts` (logic). Every endpoint is declared once through `route({...})` in [core/http.ts](../apps/api/src/core/http.ts); that single declaration provides input validation, authentication, the verified-contact gate, staff permission checks, rate limiting, the response envelope and the generated API reference.

**worker** (`apps/worker`) consumes BullMQ queues: `media`, `email`, `sms`, `notifications`, `search`, `moderation`, `feed`, `analytics`, `maintenance`. Job payloads carry ids, not content, and each processor re-reads current state, so a job that runs late or twice still does the right thing. Jobs retry with exponential backoff; a job that exhausts its retries stays in the queue's failed set (the dead-letter view), is counted in `/metrics`, shown in Admin → System health, and reported to the error tracker.

## Shared packages

Logic that must agree between processes lives in `packages/`:

- `types` — Zod request schemas and response types. The API validates with them and the web app uses the same schemas for form validation, so client and server cannot disagree about what is valid.
- `config` — the brand, product limits, and environment validation. Secrets have no defaults; production refuses development-only settings (see [Deployment](deployment/README.md)).
- `database` — Prisma schema and migrations, plus the **visibility rules** (`visiblePostWhere` / `visiblePostSql`) used by every query that lists posts, so privacy cannot be forgotten in one feed.
- `feed`, `moderation` — pure functions with no I/O, unit-tested exhaustively.
- `verification`, `storage`, `search` — provider interfaces with their adapters.

## Data model

PostgreSQL, via Prisma ([schema](../packages/database/prisma/schema.prisma)). Conventions:

- Primary keys are UUIDv7 (time-ordered), which keeps index inserts local and makes `(created_at, id)` keyset pagination stable.
- User-generated content is soft-deleted (`deleted_at`) and purged by a retention job; join rows (likes, follows) are hard-deleted.
- Counters (`like_count`, `followers_count`, …) are denormalised and updated in the same transaction as the row they count.
- Full-text search vectors are maintained by database triggers and indexed with GIN; handles and names use trigram indexes.
- Credentials and account state live in `users`; everything public lives in `user_profiles`. The single `userSummarySelect` lists exactly the public-safe columns, so an email address or password hash cannot be serialised by accident.

Main groups: accounts and sessions · verification · social graph (follow, block, mute, restrict) · media · posts, polls, comments, reposts, bookmarks · stories · conversations and messages · notifications · reports, cases, actions, suspensions, rules · admin, audit log, configuration, analytics.

## Home feed

`GET /feed/following` is chronological. `GET /feed/for-you` and Explore's recommendations run a pipeline ([packages/feed](../packages/feed/src/pipeline.ts)):

1. **Candidate generation** (SQL, bounded): recent posts and reposts from followed accounts, posts people you follow engaged with, posts on topics you follow or engage with, and trending public posts.
2. **Eligibility** — visibility, blocks, mutes, hidden posts, already-seen posts.
3. **Ranking** — a weighted score from recency, engagement, relationship strength (affinity learned from your interactions), topic interest, author quality, and negative feedback ("not interested").
4. **Safety** — content under review, and repeat offenders outside your network, are not amplified.
5. **Diversity** — no more than two posts from one author in any ten, never two in a row while others are available, and a hard cap per author per ranked snapshot. With few authors to choose from, spacing relaxes rather than hiding posts.
6. **Pagination** — the ranked list is stored as a short-lived snapshot in Redis and paged with a cursor, so scrolling never repeats or skips.

There is no randomness: the same state produces the same feed.

## Media pipeline

Large files never pass through the API:

1. The client asks for an upload (`POST /media/uploads`); the API checks type, size and quota, and returns a **signed PUT URL** bound to that exact content type and length.
2. The browser uploads straight to the private `uploads` bucket (with progress).
3. The client confirms (`POST /media/:id/complete`); the API verifies the object exists and queues a job.
4. The worker identifies the file from its bytes (the declared type is not trusted), scans it when a scanner is configured, and **re-encodes** it: images to WebP in up to three sizes with metadata (EXIF, GPS) stripped; video to H.264 MP4 at 480p/720p with the index up front for streaming, plus a poster frame.
5. Renditions go to the public `media` bucket under immutable keys, served through the CDN. The raw upload is deleted.

States: `PENDING_UPLOAD → UPLOADED → PROCESSING → READY`, or `REJECTED` (the file itself is bad) / `FAILED` (processing failed after retries). A post or story with unprocessed media is `PROCESSING` and visible only to its author; it is published when the media is ready and withdrawn if it fails.

## Realtime

Socket.IO on the API, authenticated with the same session as REST, using the Redis adapter so any API replica can deliver to any connection (and the worker can emit through Redis). Delivery is to per-user rooms; which conversations a message fans out to is decided from the database, never from a room name the client supplies. Presence is a Redis hash with a TTL refreshed by heartbeats, so a crashed replica cannot leave someone "online".

Messages are idempotent on a client-generated id, so a send retried after a network drop is never duplicated; the client reconciles its optimistic copy with the echoed message.

## Identity verification

A provider abstraction with three implementations: disabled, development-only mock, and an HTTP adapter for an authorised provider. The platform stores a status, the provider's opaque reference and a one-way fingerprint — never identity numbers, documents, OTPs or biometrics. See [verification/README.md](verification/README.md).

## Monetisation (architecture only)

`BillingService` ([apps/api/src/modules/billing](../apps/api/src/modules/billing/billing.service.ts)) defines the provider interface (`createCheckout`, `getPayment`, webhook verification) and the planned products: creator subscriptions, business plans, promoted posts, advertising, premium profile features, marketplace, paid content. **No provider is implemented and nothing can be bought.** `PAYMENT_PROVIDER` accepts only `none`; `POST /billing/checkout` answers `501`; the creator and business hubs label these as "Coming soon". Enabling billing means implementing the interface against a real payment provider, adding the persistence for orders/subscriptions/payouts, and never recording a payment as successful except on the provider's confirmation.

## Scaling

The design scales by adding replicas before it needs restructuring.

| Scale | What changes |
| --- | --- |
| **100 – 10,000 users** | One instance each of web, API, worker; a small managed PostgreSQL and Redis; a CDN in front of the media bucket. |
| **10,000 – 100,000** | 2–4 API replicas (stateless; sessions are tokens, realtime uses the Redis adapter). A dedicated worker deployment for the `media` queue (CPU-bound). PostgreSQL read replica for analytics and admin. Connection pooling (PgBouncer). |
| **100,000 – 1,000,000** | Move search to a dedicated engine behind the existing `SearchProvider` interface. Precompute Following feeds for active users (fan-out on write) behind the existing feed service. Partition append-heavy tables (`analytics_events`, `notifications`, `messages`) by time. Separate Redis instances for queues and cache. |
| **1,000,000+** | Lift the hot modules (messaging, feed, media) into their own services — each already depends only on the `Deps` interfaces and typed job contracts. Shard messaging by conversation. A trained ranker behind the existing `Ranker` interface. |

Things already in place for that path: cursor pagination everywhere (no offsets on large tables, no unbounded lists), bounded candidate queries, denormalised counters, immutable CDN-cacheable media keys, idempotent jobs, per-route rate limits, and interfaces at every external dependency.
