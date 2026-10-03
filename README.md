# REAL

**Your Campus. Your Community. Verified.**

REAL is a verified, college-only social network. A student signs up with their official college email address, confirms a code sent to it, and is placed in their own college: its feed, its people, their department and their batch. Nothing a student posts is visible to anyone who is not signed in.

The first release is a **campus beta for one college**: sign-up and onboarding, profiles, the campus feed, posts, comments, follows, direct messages, notifications, search, privacy controls, and the moderation and admin tooling needed to run it. How sign-up, membership and privacy work is described in [docs/campus.md](docs/campus.md).

It is one codebase, deployed as three processes:

| Process | What it does | Code |
| --- | --- | --- |
| **web** | Next.js app: every screen a person sees | [apps/web](apps/web) |
| **api** | REST API and WebSocket gateway; owns all authorisation | [apps/api](apps/api) |
| **worker** | Background jobs: media processing, email, push, feeds, retention | [apps/worker](apps/worker) |

backed by PostgreSQL, Redis and S3-compatible object storage.

## Status

The product works end to end and is covered by automated tests at three levels (see [Testing](#testing)). What a deployment still needs is **credentials and decisions that code cannot supply**: an email provider, a domain with TLS, object storage, and — before real users — legal review of the placeholder Terms and Privacy pages. Identity verification, SMS and payments are off unless you connect a provider; the product says so in the UI rather than pretending.

[docs/production-readiness.md](docs/production-readiness.md) has the full feature matrix and the launch checklist.

## Quick start

Requirements: Node.js 22+, PostgreSQL 16+, Redis 7+, an S3-compatible store (MinIO locally), and `ffmpeg` for video.

```sh
npm install

# With Docker:
npm run setup                 # creates .env with generated secrets, starts services, migrates, seeds

# Without Docker (macOS: brew install postgresql@16 redis minio ffmpeg):
npm run setup -- --env-only   # creates .env with generated secrets
npm run services:native start # Redis + MinIO in ./.data (PostgreSQL is expected to be running)
npm run setup -- --native     # creates databases, migrates, creates buckets, seeds

npm run college:setup         # the pilot college: its email domain, departments and courses
npm run dev                   # web :3000, api :4000, worker
```

Only addresses on the pilot college's domain can sign up. `npm run college:setup -- --domain yourcollege.ac.in` sets which domain that is; see [docs/campus.md](docs/campus.md#configuring-the-pilot-college).

Open <http://localhost:3000>. The seed prints the password shared by its fictional accounts (`demo`, `asha_creates`, `admin_demo`, …); set `SEED_PASSWORD` to choose it. API reference: <http://localhost:4000/api/v1/docs>.

In development, email is not sent: each message, including the sign-up code, is written to a **development-only outbox** (`GET /api/v1/auth/dev/outbox?to=<address>`). That endpoint does not exist in production, where a real email provider is required.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run web, API and worker with reload |
| `npm run typecheck` (`npm run lint`) | Type-check every workspace |
| `npm test` | Unit and integration tests (needs the local services) |
| `npm run test:unit` | Unit tests only (no services needed) |
| `npm run test:integration` | The real API + worker against a test database, Redis and storage |
| `npm run test:e2e` | Browser tests against a production build, on an isolated stack |
| `npm run build` | Production builds of API, worker and web |
| `npm run db:migrate` / `db:migrate:dev` | Apply migrations / create a new one |
| `npm run db:seed -- --reset` | Reload the fictional seed data |
| `npm run college:setup -- --domain <domain>` | Create or update the pilot college, its verified email domain and its catalogue |
| `npm run admin:grant -- <username> [ROLE]` | Give an account a staff role (how the first admin is made) |
| `npm run docs:api` | Regenerate [docs/api](docs/api) from the route declarations |
| `npm run brand:assets` | Regenerate the app icons from the official wordmark |

## Repository layout

```
apps/
  web/        Next.js (App Router) — pages, components, service worker
  api/        Express — modules/<feature>/{routes,service}.ts, core/ (auth, errors, realtime…)
  worker/     BullMQ processors — media, delivery (email/SMS/push), signals, maintenance
packages/
  config/         brand, environment validation, product limits
  database/       Prisma schema, migrations, seed, visibility rules
  types/          request schemas (Zod) and response types shared by API and web
  auth/           password hashing, tokens, RBAC
  feed/           ranking pipeline (pure functions)
  moderation/     rule engine and enforcement planning (pure functions)
  verification/   identity-provider abstraction and adapters
  search/         search provider (PostgreSQL full-text + trigram)
  storage/        object-storage abstraction
  jobs/           queue names and typed job contracts
  observability/  error reporting and trace correlation
e2e/          Playwright specs and the isolated end-to-end stack
deploy/       reverse-proxy configuration
docs/         architecture, deployment, operations, security, testing, verification, moderation
```

## Testing

| Level | What runs | Count |
| --- | --- | --- |
| Unit | Pure logic: campus rules (college email, academic years, batches), ranking, moderation rules, validation, tokens, colour contrast; the wordmark, entry page and navigation guards | 238 tests, 11 files |
| Integration | The real API and worker against PostgreSQL, Redis and object storage — nothing mocked. Includes college sign-up, the one-time code, onboarding, the database constraints and privacy | 209 tests, 11 files |
| End-to-end | A real browser against a production build: 29 core journeys starting from college-email sign-up, extended journeys, accessibility (axe, WCAG 2.1 A/AA, light and dark), every screen at eight widths | 83 tests, 5 files |

Details and how to run each: [docs/testing.md](docs/testing.md).

## Documentation

- [Campus beta](docs/campus.md) — college sign-up, membership, onboarding, privacy, what is switched off and what is not built
- [Architecture](docs/architecture.md) — how the pieces fit, the data model, feed ranking, media pipeline, realtime, scaling
- [Deployment](docs/deployment/README.md) — environment variables, images, reverse proxy, migrations, first admin
- [Operations](docs/operations.md) — health, metrics, logs, backups and recovery, incidents, troubleshooting
- [Security](docs/security.md) — what is enforced and where, and what still needs outside review
- [Identity verification](docs/verification/README.md) — provider contract, what is and is not stored
- [Moderation](docs/moderation.md) — reports, queue, decisions, enforcement, audit
- [Testing](docs/testing.md)
- [API reference](docs/api/README.md) (generated)
- [Production readiness](docs/production-readiness.md) — feature matrix and launch checklist
- [Legal and compliance checklist](docs/verification/compliance-checklist.md)

## Branding

The product is called **REAL**. Its name, tagline, colours, wordmark and support address are defined once in [packages/config/src/brand.ts](packages/config/src/brand.ts); components, emails, icons and metadata read from there.

The logo is the official wordmark and nothing else: the black wordmark on light surfaces and the white one on dark surfaces, rendered through one component, [`<RealWordmark>`](apps/web/src/components/brand.tsx). The supplied files in `apps/web/public/brand/` are kept as they are; `npm run brand:assets` makes the small copies that pages load, and the app icons, from them. There is no separate icon.
# REAL
