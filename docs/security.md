# Security

What REAL enforces, where in the code, and what still needs review by people outside the project. Each control below is exercised by an automated test unless noted.

## Principles

- **The server decides.** The web app hides what you cannot do, but every permission is checked again by the API against the database. A hidden button is never the control.
- **Fail closed.** A missing secret, a development-only provider in production, or a malformed request stops the process or the request; nothing silently degrades to an insecure mode.
- **Collect little, expose less.** Public responses are built from an allow-list of public columns; identity verification stores an outcome, not identity data.

## College sign-up

An account can only be created by confirming a code emailed to an address on a verified college domain. The full description is in [campus.md](campus.md); the controls:

| Control | Detail |
| --- | --- |
| College is derived, never supplied | The server maps the confirmed address's domain to a college in `college_domains`. Sign-up and onboarding bodies are strict: a `collegeId`, `role` or `verified` field is a 400, not something to ignore. |
| No account before proof | Step 1 and step 2 create only a pending sign-up row. The account, its verified state and its `STUDENT` membership are written together in step 3, which needs the single-use token from step 2. |
| One-time code | 6 digits from a CSPRNG; stored only as an HMAC keyed with a server secret and bound to the address; valid 10 minutes; 5 guesses, counted atomically before comparison; confirmable once. |
| Throttling | One code per address per 60 seconds and 5 per hour (enforced in the database under a per-address lock), plus per-IP limits on requesting and confirming codes. |
| Enumeration | For an address on a supported domain the answer is identical whether or not it already has an account. |
| Cross-college integrity | Composite foreign keys and `CHECK` constraints make it impossible to store a membership whose department, course or batch belongs to another college, independently of application code. |
| Email changes | A student's email can only be replaced by another address of their own college, and only once a code sent to the new address is confirmed. Until then the account keeps its verified email, so an address cannot be claimed by someone who does not control it. |
| No other door | The open registration endpoint has been removed; Google sign-in creates an account only for an address on an open college's domain. |

## Authentication and sessions

| Control | Detail |
| --- | --- |
| Password storage | Argon2id; rehashed on sign-in if parameters change. Minimum 10 characters; rejected if it contains the username or email, or is a common password. Never logged, never returned. ([packages/auth](../packages/auth/src/password.ts)) |
| Sessions | Short-lived access token (15 min, JWT) + opaque refresh token (30 days) stored hashed. Both in `HttpOnly`, `SameSite=Lax`, `Secure` cookies; the refresh cookie is scoped to `/api/v1/auth`. Page scripts cannot read either. |
| Rotation and theft detection | Every refresh issues a new refresh token. Presenting a superseded one (outside a 20-second window for concurrent tabs) revokes the session. |
| Revocation | Logout, logout-all, password change, suspension and deactivation revoke sessions server-side immediately (Redis revocation list checked on every request), and drop their WebSocket connections. |
| Brute force | Per-IP rate limit on sign-in; account lock after 8 consecutive failures with doubling duration; identical response for "wrong password" and "no such account". |
| Enumeration | Password reset and recovery always answer the same way whether or not the account exists. |
| Single-use tokens | Reset links and one-time codes are stored hashed, expire, and are consumed atomically. Codes are burned after 5 wrong guesses, and each guess is counted in the database before it is compared, so parallel requests get no extra tries. |
| New-device alert | A sign-in from an unrecognised device and network sends a security email. Login activity and active sessions are visible to the user, who can revoke any of them. |
| Verified contact gate | Posting, following, messaging, uploading and reporting require a confirmed email address or mobile number. |

## Authorisation

- **Ownership is part of the query.** Editing or deleting looks the row up *by id and owner*; someone else's id is simply "not found".
- **Visibility is centralised.** Post visibility (public / followers / only me), private accounts, blocks and moderation status are applied by one shared rule set used by every feed, profile, search and hashtag query.
- **Blocks hide existence.** A blocked viewer gets the same 404 as for an account that does not exist.
- **Staff (RBAC).** Five roles with explicit permissions ([rbac.ts](../packages/auth/src/rbac.ts)). The role is read from the database on every privileged request, so revoking it takes effect on the next request. Ordinary members receive `403` from every admin endpoint; staff can only manage roles below their own; contact details are shown only to roles with `users.view_contact`; message oversight is aggregate counts only.
- **Realtime.** Sockets authenticate with the same session; conversation fan-out comes from database membership, never from a client-supplied room.

## Request handling

| Threat | Control |
| --- | --- |
| CSRF | Cookie-authenticated writes need the double-submit `X-CSRF-Token` (HMAC-signed) and an allowed `Origin`. |
| XSS | User text is tokenised and rendered as React text nodes; nothing user-written is ever injected as HTML. Outbound links are http(s) only with `rel="noopener noreferrer nofollow ugc"`. A strict Content-Security-Policy with a per-request script nonce and `strict-dynamic`; no inline event handlers; `object-src 'none'`; `frame-ancestors 'none'`. |
| Injection | All database access is through Prisma or parameterised `Prisma.sql`; search input is converted to a safe tsquery. |
| Malformed input | Every body, query and path is validated by a Zod schema before the handler runs; unknown shapes are rejected with field-level errors. Body limit 256 KB. |
| Abuse | Named rate limits per endpoint class (sign-in, sign-up, posting, following, messaging, uploads, reports, search, verification) keyed by user or IP, plus a global per-IP ceiling, returning `429` with `Retry-After`. |
| Clickjacking / sniffing | `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS in production. |
| Information leaks | One error format with a request id; unexpected errors return a generic message and never a stack trace. Logs redact credentials and omit query strings. |
| CORS | Only the configured origins, with credentials. |

## Uploads

- The API never receives file bytes. It issues a signed URL bound to the declared content type and exact length; the object lands in a private bucket that is never served.
- The worker identifies the file from its bytes, not its name or declared type; allow-list only (no SVG, HTML or executables).
- Photos and video are re-encoded before publication, which removes embedded metadata (EXIF, GPS) and anything that is not image or video data.
- With `CLAMAV_HOST` set, every upload is scanned before processing and infected files are rejected. Without a scanner, document attachments are disabled in production, because documents are stored as uploaded.
- Private files (message attachments, data exports) are only reachable through short-lived signed URLs, and documents are served with `Content-Disposition: attachment`.

## Privacy

- **Nothing about students is public.** Profiles, posts, comments, hashtags, search, feeds and suggestions all require a session. The web app redirects signed-out visitors to log in, `robots.txt` disallows everything but the entry, sign-in, sign-up and legal pages, and student pages carry fixed metadata so no name or text reaches a link preview.
- **The college email is private.** It is returned only to its owner. Usernames are never derived from it.
- **Academic details** (department, course, year) are sent only to students of the same college, and a student can hide them.
- **Responses about other users** come from one allow-listed select; email, phone, password hash and verification details cannot be included by accident.
- **Verification** stores a status, the provider's opaque reference, the method name and an HMAC fingerprint — see [verification](verification/README.md). A redactor strips identity-shaped keys and Aadhaar/VID-shaped numbers from anything written to audit metadata.
- **Reports** never reveal the reporter to the reported account.
- **Analytics** events carry an allow-listed name, a user id and a few non-identifying properties: no IP, no user agent, no content.
- **Push notifications** carry a generic line ("New message from …"), not message or post content.
- **Retention**: configurable windows for analytics events, login events and deleted content; expired stories are erased; account deletion has a grace period and then erases the account's personal data. Users can export their data.
- **Search history** is kept only in the browser's local storage.

## Secrets and configuration

- Secrets come only from the environment; there are none in the source, and none have defaults. Start-up validation rejects short or placeholder values and requires the three signing secrets to differ.
- No secret is exposed to the browser: only `NEXT_PUBLIC_*` values (public URLs and the VAPID public key) are compiled into the web bundle.
- Container images contain no secrets.

## Dependencies

`npm audit --omit=dev` reports no known vulnerabilities in production dependencies (checked in CI). Two moderate advisories remain in development-only tooling (the Vitest test runner); they are not part of any deployed artefact.

## What still needs outside review

Automated tests show the controls behave as designed. They do not replace:

1. **A penetration test** of a staging deployment, including the reverse proxy and storage configuration.
2. **Review of the infrastructure** this document cannot see: network policy, database and bucket permissions, secret-manager access, TLS configuration, backups.
3. **Legal review** of the Terms and Privacy pages (currently marked as placeholders in the UI), data-processing agreements with each provider, and — if identity verification is enabled — the provider contract and consent wording. See the [compliance checklist](verification/compliance-checklist.md).
4. **Operational readiness**: who is on call, who handles privacy requests and law-enforcement requests, and the moderation staffing to meet any legally required response times.
5. **Abuse at scale**: the automated moderation rules are keyword/pattern/limit based. There is no image or video classifier and no CSAM hash-matching integration; a service operating at scale needs both, through a specialist provider.

## Reporting a vulnerability

Publish a security contact (for example `security@your-domain`) and a `/.well-known/security.txt` before launch.
