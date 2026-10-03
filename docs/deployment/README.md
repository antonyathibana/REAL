# Deployment

This describes how to run REAL in production. It is vendor-neutral: any host that can run three containers, plus managed PostgreSQL, Redis and S3-compatible storage, will do.

> **What has and has not been verified.** The production *builds* of all three apps are built and tested on every run of the test suite, and the web app is exercised in a browser as a production build with its real Content-Security-Policy. The **container images, `docker-compose.prod.yml` and the nginx configuration have not been built or run** — the machine they were written on has no Docker. Build them and run the smoke checks in [After deploying](#after-deploying) in a staging environment first.

## Topology

```
DNS ─▶ reverse proxy (TLS, HTTP/2) ─┬─▶ web     :3000   Next.js
                                    ├─▶ api     :4000   REST  (/api/*)
                                    └─▶ api     :4000   WebSocket (/socket.io/*)
                                        worker          no inbound traffic
        managed PostgreSQL 16+ · managed Redis 7+ · S3-compatible storage · CDN for the media bucket
```

Web, API and WebSocket share **one public origin**. That keeps cookies host-only and `SameSite=Lax`, needs no cross-origin configuration, and lets the browser's Content-Security-Policy stay tight.

| Component | Notes |
| --- | --- |
| web | Stateless. `Dockerfile.web`. Its public URLs are compiled in, so one image per environment. |
| api | Stateless; run 2+ replicas. `Dockerfile.api`. Liveness `GET /health`, readiness `GET /ready`. |
| worker | 1+ replicas. `Dockerfile.worker` (includes ffmpeg). Readiness on `WORKER_PORT` `/ready`. Scale it for media load. |
| PostgreSQL | 16+. Extension `pg_trgm` is created by the first migration (the role needs permission, or create it beforehand). |
| Redis | 7+. **`maxmemory-policy noeviction`** — the job queues live here, and an evicted key is a lost job. Persistence (AOF) on. |
| Object storage | Three buckets (below). |
| CDN | In front of the media bucket; objects are immutable, so cache them for a year. |

## 1. Provision

**Buckets**

| Bucket | Access | Used for |
| --- | --- | --- |
| `STORAGE_BUCKET` (media) | Public read (`GetObject` only), behind the CDN | Processed photos and video |
| `STORAGE_BUCKET_UPLOADS` | Private. CORS: allow `PUT` from your site's origin with headers `content-type`, `content-length` | Raw uploads, held only until processed |
| `STORAGE_BUCKET_PRIVATE` | Private | Message attachments and data exports, read through short-lived signed URLs |

Give the application credentials access to these three buckets only. Add a lifecycle rule to expire objects in `uploads` after 2 days (a safety net; the worker deletes them itself). `npm run storage:init` creates and configures the buckets on stores that allow it (it is what local development uses).

**Database role** — a dedicated role that owns the application's schema and nothing else. Require TLS.

**Email** — any provider with an SMTP endpoint. Authenticate your sending domain (SPF, DKIM, DMARC) or verification emails will land in spam.

**TLS certificate** for your host name.

## 2. Configure

Copy [.env.production.example](../../.env.production.example) and fill it in — ideally into your platform's secret manager rather than a file. The API and worker validate the whole configuration at start-up and exit with a list of problems if anything is wrong.

**Required:** `APP_URL`, `API_URL`, `CORS_ORIGINS` (all `https`), `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `SESSION_SECRET`, `IDENTITY_FINGERPRINT_PEPPER` (three different random values of 32+ characters), `COOKIE_SECURE=true`, storage credentials and bucket names, `CDN_URL` (`https`), `EMAIL_PROVIDER=smtp` with `SMTP_HOST`, `EMAIL_PROVIDER_KEY` and an `EMAIL_FROM` on your own domain, `TRUST_PROXY`, and the web app's `NEXT_PUBLIC_*` values.

**Optional capabilities.** Each may be switched off, never half-configured:

| Capability | Off | On |
| --- | --- | --- |
| Identity verification | `VERIFICATION_PROVIDER=none` — the product shows "not available yet" | `production` + URL, key and webhook secret. Requires a contract with an authorised provider and legal review. [Details](../verification/README.md) |
| SMS | `SMS_PROVIDER=none` — sign-up and recovery are email-only; the mobile option is not offered | `http` + `SMS_HTTP_URL`, `SMS_PROVIDER_KEY` (and DLT sender / template ids for India) |
| Malware scanning | `CLAMAV_HOST` empty — document attachments in messages are disabled; photos and video are still re-encoded | `CLAMAV_HOST` = a clamd daemon |
| Web push | VAPID keys empty | Both VAPID keys, and `NEXT_PUBLIC_VAPID_PUBLIC_KEY` at web build time |
| Error tracking | `SENTRY_DSN` empty — errors go to the logs | A Sentry-compatible DSN |
| Metrics | `METRICS_TOKEN` empty — `/metrics` answers 404 | A token the scraper presents as `Authorization: Bearer …` |
| Google sign-in | `GOOGLE_CLIENT_ID` empty | An OAuth client id |
| Payments | `PAYMENT_PROVIDER=none` (the only value) | Not implemented |

Never accepted in production: `VERIFICATION_PROVIDER=mock` or `sandbox`, `EMAIL_PROVIDER=console`, `SMS_PROVIDER=console`, non-`https` URLs, placeholder secrets, `COOKIE_SECURE=false`. What is switched off is logged once at start-up as `configuration: …` warnings.

**`TRUST_PROXY`** must equal the number of proxies between the internet and the API (1 for the bundled nginx; 2 with a CDN or load balancer in front of it). If it is too low, every request appears to come from the proxy and per-IP rate limits throttle everyone together; too high, and clients can spoof their address.

### SMS gateway contract

With `SMS_PROVIDER=http` the worker sends one request per message:

```
POST {SMS_HTTP_URL}
Authorization: Bearer {SMS_PROVIDER_KEY}
Content-Type: application/json

{ "to": "+919812345678", "message": "123456 is your REAL verification code. …",
  "template": "phone-otp" | "recovery-code",
  "senderId": "{SMS_SENDER_ID}", "templateId": "{SMS_TEMPLATE_PHONE_OTP | SMS_TEMPLATE_RECOVERY_CODE}" }
```

Any `2xx` means accepted; `429` and `5xx` are retried; other `4xx` are treated as permanent. Point it at your provider's API if it accepts this shape, or at a small bridge that translates. In India, sending requires a DLT-registered sender id and approved templates.

## 3. Build

```sh
export REGISTRY=registry.example/real RELEASE_VERSION=$(git rev-parse --short HEAD)
docker compose -f docker-compose.prod.yml --env-file .env.production build
```

The web image takes `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_WS_URL`, `NEXT_PUBLIC_MEDIA_ORIGINS` (and optionally `NEXT_PUBLIC_VAPID_PUBLIC_KEY`) as **build arguments**. `NEXT_PUBLIC_MEDIA_ORIGINS` lists every origin the browser loads media from or uploads to — the CDN host and the storage endpoint that signed URLs point at — and becomes part of the Content-Security-Policy; if an origin is missing, images or uploads are blocked by the browser.

No secret is baked into any image.

Without containers: `npm ci && npm run build`, then run `npm run start:api`, `npm run start:worker` and `npm run start:web` under your process manager with the environment set.

## 4. Migrate, then start

```sh
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm migrate
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

Migrations are applied by a one-off job (`prisma migrate deploy`), never by the application at start-up, so that two replicas starting together cannot race. Run it before starting the new version; migrations are written to be compatible with the previous version of the code, so the order is always *migrate, then deploy*.

`SERVER_NAME` and `TLS_CERT_DIR` (a directory with `fullchain.pem` and `privkey.pem`) configure the bundled nginx — see [deploy/nginx/real.conf](../../deploy/nginx/real.conf). If you terminate TLS elsewhere, keep its routing rules: `/api/` and `/socket.io/` (with WebSocket upgrade) to the API, everything else to web, and pass `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Request-Id`.

## 5. Create the first administrator

Register an account through the site, confirm its email, then on a host with database access:

```sh
npm run admin:grant -- <username> SUPER_ADMIN
```

There is intentionally no web page or API that can create the first staff account. After that, manage staff in **Admin → Staff**.

## After deploying

Smoke checks for every release:

1. `GET /health` → 200 and `GET /ready` (inside the network) → 200 with every check `ok`.
2. Worker `/ready` → 200.
3. Start-up logs show no `Invalid environment configuration` and list only the `configuration:` notices you expect.
4. Register → the verification email arrives → confirm → post text → post a photo and see it appear (this exercises storage, the queue, the worker and the CDN) → send a message between two accounts in two browsers and see it arrive without reloading (WebSocket through the proxy).
5. Browser console: no Content-Security-Policy violations.
6. Admin → System health shows queues draining and nothing in `failed`.

## Rolling back

Deploy the previous image tag. Migrations are additive and backwards-compatible, so the previous code runs against the newer schema. There are no automated down-migrations: to undo a schema change, ship a new forward migration; to undo data damage, restore from backup (see [Operations](../operations.md#backup-and-recovery)).

## Releases

- Tag images immutably (git SHA); set `RELEASE_VERSION` so error reports carry it.
- Zero-downtime: the API stops accepting connections on `SIGTERM`, finishes in-flight requests and exits (15 s limit); the worker lets running jobs finish (30 s) and unfinished jobs are retried.
- Keep secrets out of images, build arguments, logs and source control. Rotate `JWT_SECRET` to sign everyone out; do **not** rotate `IDENTITY_FINGERPRINT_PEPPER` unless you intend every verified user to verify again.

## Local development stack

[docker-compose.yml](../../docker-compose.yml) is for development only: it runs PostgreSQL, Redis, MinIO and a mail catcher locally, with development providers. Do not expose it to the internet.
