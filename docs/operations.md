# Operations

How to tell whether REAL is healthy, what to do when it is not, and how to get data back.

## Health

| Endpoint | Meaning | Use for |
| --- | --- | --- |
| API `GET /health` | The process is up. Touches no dependency. | Liveness / restart decisions |
| API `GET /ready` | Database, Redis, object storage and the queue all answered. 503 with a per-check breakdown otherwise. | Readiness / load-balancer membership |
| Worker `GET /ready` (on `WORKER_PORT`) | Same four dependencies from the worker's side | Worker readiness |
| Admin → System health | The same checks, plus queue depths and failed jobs, for staff with `system.health` | Day-to-day visibility |

`/ready` and `/metrics` should be reachable only from your private network (the bundled nginx config blocks them from the internet).

## Metrics

`GET /metrics` on the API returns Prometheus text when called with `Authorization: Bearer $METRICS_TOKEN` (it answers 404 without a configured token).

| Metric | What to watch |
| --- | --- |
| `real_http_request_duration_seconds{route,method,status}` | p95 latency per route; rate of `status="5xx"` |
| `real_queue_jobs{queue,state}` | `waiting` growing = workers not keeping up. `failed` > 0 = jobs out of retries, needing a look |
| `real_feed_generation_seconds{feed}` | Cost of ranking a feed |
| `real_domain_events_total{event}` | Sign-ups, posts, messages, reports per interval |
| `real_websocket_connections_total` | Realtime connection churn |
| `real_api_*` | Node.js process: event-loop lag, heap, CPU |

Suggested alerts: 5xx rate above 1% for 5 minutes · p95 latency above 1 s for 10 minutes · `/ready` failing · `real_queue_jobs{state="waiting"}` above a few hundred for 10 minutes on `media` or `email` · any increase in `real_queue_jobs{state="failed"}` · event-loop lag above 200 ms.

## Logs

API and worker write one JSON object per line to stdout (pino). Ship stdout to your log store.

- Every API log line for a request carries `req.id` — the **request id**, which is also returned to the client as `X-Request-Id` and shown in every error response. A user reporting "something went wrong" can give you that id.
- When a request arrives with a W3C `traceparent` header, its `traceId` is logged too, joining the application logs to your distributed trace.
- Credentials, tokens, cookies, one-time codes and password fields are redacted at the logger. Query strings are not logged (they can carry search terms).
- Unexpected errors are logged as `unhandled error` with the request id, the **route template** (never the raw URL) and the user id.

The audit log (Admin → Audit logs, table `audit_logs`) is separate: it records security-relevant and privileged actions — sign-ins, password changes, staff decisions, configuration changes — with actor, target, request id and time.

## Error tracking

Set `SENTRY_DSN` to send unexpected API errors and exhausted worker jobs to Sentry or any service that accepts the Sentry envelope protocol. Reports contain the exception, service, route template, request/trace ids and user id; never request bodies, headers, cookies or content. Identical errors within ten seconds are sent once. If the tracker is unreachable the application carries on and logs `error report not delivered`.

## Tracing

Request and trace ids are propagated and logged as above. Spans are not produced by default. To add them, run the processes with an OpenTelemetry preload:

```sh
node --import ./otel-preload.mjs apps/api/dist/main.js
```

where the preload starts `@opentelemetry/sdk-node` with the HTTP, Express, `pg` and `ioredis` auto-instrumentations and your exporter. No application code changes are needed, and the trace ids in the logs will match the spans.

## Background jobs

| Queue | Jobs | Retries |
| --- | --- | --- |
| `media` | process (validate, scan, transcode, thumbnails), cleanup | 3, exponential from 10 s |
| `email`, `sms` | send | 5 / 3 |
| `notifications` | web push | 3 |
| `moderation` | automated checks; expire enforcement (every 5 min) | 3 |
| `feed` | flush view counts (30 s), refresh trending (5 min), affinity | 2 |
| `analytics` | aggregate daily metrics (30 min) | 3 |
| `maintenance` | expire stories and verifications (15 min), stale uploads and account deletions (hourly), purge deleted content (daily), data exports | 3 |
| `search` | index sync (no-op with PostgreSQL search) | 5 |

A job that fails all its attempts stays in the queue's `failed` set for 7 days: that is the dead-letter view. It is counted in `real_queue_jobs{state="failed"}`, listed in Admin → System health and reported to the error tracker. Jobs are idempotent, so after fixing the cause a failed job can be retried from a BullMQ dashboard or simply re-triggered by the user action.

## Backup and recovery

Nothing here is automatic: backups are configured in your infrastructure. This is what must be covered and how to test it.

| What | How | Target |
| --- | --- | --- |
| **PostgreSQL** | Managed-service automated backups with point-in-time recovery (WAL), retained 14+ days; plus a nightly logical dump copied to a different account/region | RPO ≤ 5 minutes, RTO ≤ 1 hour |
| **Object storage** | Bucket versioning on `media` and `private`; cross-region replication if the provider offers it. `uploads` is transient and needs no backup | Deleted or overwritten objects recoverable for 30 days |
| **Redis** | AOF persistence. Redis holds queues, rate limits, caches and presence — all rebuildable except queued jobs | Losing it loses jobs in flight; see below |
| **Secrets** | In a secret manager with its own backup and access log. `IDENTITY_FINGERPRINT_PEPPER` in particular must survive a disaster | Recoverable independently of the application hosts |

Logical dump and a restore test (run the test monthly, against a scratch database, never production):

```sh
pg_dump --format=custom --no-owner --file="real-$(date -u +%Y%m%dT%H%M%SZ).dump" "$DATABASE_URL"

createdb real_restore_test
pg_restore --no-owner --dbname=real_restore_test real-<timestamp>.dump
psql real_restore_test -c 'SELECT count(*) FROM users' -c 'SELECT max(created_at) FROM posts'
dropdb real_restore_test
```

A backup that has never been restored is not a backup. Record each drill: date, backup used, time taken, row counts checked.

**Restoring after data loss**

1. Put the site in maintenance: set `maintenance.banner` in Admin → Configuration, or stop the API.
2. Restore PostgreSQL to a new instance at the chosen point in time; verify row counts and the latest timestamps.
3. Point `DATABASE_URL` at it, run `migrate` (a no-op if the schema already matches), start the API and worker.
4. Media objects created after the restore point still exist in storage but have no rows; they are unreferenced and can be left or cleaned up by prefix. Media rows whose objects were lost show as broken images — restore those objects from bucket versioning.
5. If Redis was lost: start with an empty Redis. Sessions survive (they are in PostgreSQL; the revocation cache refills). Queued jobs are gone: media stuck in `UPLOADED`/`PROCESSING` can be re-queued by asking the affected users to re-upload, or by re-enqueuing `media.process` for those ids.

## Incident response

1. **Detect** — an alert, or a user report with a request id.
2. **Assess** — `/ready` for dependencies; the 5xx rate and latency by route; queue depths; the most recent deploy.
3. **Mitigate first** — roll back the release; or use the runtime switches in Admin → Configuration, which take effect within 30 seconds without a deploy: `registration.open` (stop sign-ups), `uploads.video.enabled` (shed transcoding load), `feed.forYou.enabled` (fall back to the chronological feed), `maintenance.banner`.
4. **Account compromise** — the user (or staff, via suspension) can end every session at once; changing a password does it automatically. A stolen refresh token is detected on reuse and its session revoked.
5. **Suspected breach** — rotate `JWT_SECRET` and `SESSION_SECRET` (signs everyone out), rotate provider and storage credentials, preserve logs and the audit trail, and follow your legal notification obligations (see the [compliance checklist](verification/compliance-checklist.md)).
6. **Afterwards** — write down the timeline, the cause, and the change that prevents a repeat.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| API or worker exits at start with `Invalid environment configuration` | Exactly what it lists. In production: a development-only provider, a non-https URL, or a placeholder secret |
| `next build` fails prerendering `/404` with "React error #31" or "`<Html>` should not be imported" | `NODE_ENV` was not `production` during the build. The `build` script pins it; do not call `next build` directly with another `NODE_ENV` |
| Pages load but nothing is interactive; console shows CSP violations for scripts | A cache or proxy is serving one user's HTML to another (the CSP nonce is per request), or pages were statically exported. Do not cache HTML at the CDN |
| Images or uploads blocked by CSP | The origin is missing from `NEXT_PUBLIC_MEDIA_ORIGINS` at web build time |
| Uploads fail with a CORS error | The `uploads` bucket has no CORS rule allowing `PUT` from the site's origin |
| Posts stay "Processing media" | The worker is not running, cannot reach storage, or ffmpeg is missing. Check worker logs and `real_queue_jobs{queue="media"}` |
| Verification emails never arrive | SMTP credentials, or the sending domain is not authenticated. Check `real_queue_jobs{queue="email",state="failed"}` |
| Everyone is rate limited at once | `TRUST_PROXY` is too low: all requests look like they come from the proxy |
| Messages need a refresh to appear | The proxy is not upgrading `/socket.io/` to WebSocket, or `NEXT_PUBLIC_WS_URL` is wrong |
| `403 CSRF_FAILED` on every write | The site is being served from an origin not listed in `CORS_ORIGINS`, or a proxy strips the `X-CSRF-Token` header |
| Jobs disappear under memory pressure | Redis `maxmemory-policy` is not `noeviction` |
| Integration tests fail oddly with someone else's 404 page | Another local program owns a loopback port; the harness already targets its own `127.0.0.1` server — make sure tests use `ctx.url`, not the Express app, with supertest |
