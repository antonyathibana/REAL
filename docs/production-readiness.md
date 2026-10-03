# Production readiness

Status as of 2026-10-02. Two parts: the **feature matrix** (what exists and how well it is proven) and the **launch checklist** (what a deployment still has to supply).

How to read "Evidence": *unit* = pure-logic tests; *integration* = the real API and worker against PostgreSQL, Redis and object storage; *E2E* = a real browser against a production build. A feature marked COMPLETE has evidence at the level that matters for it.

## Feature matrix

| Area | Feature | Status | Evidence |
| --- | --- | --- | --- |
| **Identity** | REAL brand: one configuration for name, tagline and colours; the official wordmark (black on light, white on dark) through one component; icons generated from it; metadata; emails | COMPLETE | unit (brand, web), E2E |
| **Campus** | College-email sign-up: emailed 6-digit code, then the account. College derived from the email domain; no other way to create an account | COMPLETE; delivery needs SMTP credentials | unit, integration, E2E |
| | Onboarding: department, course, year (stored as a batch); ids checked against the student's own college | COMPLETE | unit, integration, E2E |
| | Membership: one college per account, `STUDENT` role set by the server, cross-college integrity enforced by database constraints | COMPLETE | integration, E2E |
| | Privacy: nothing readable signed out; college email never shown; academic details visible to the same college only and hideable | COMPLETE | E2E |
| | Pilot college configuration (`npm run college:setup`) | COMPLETE; the college's real email domain, location and catalogue must be entered before launch | — |
| | Feed, search and discovery partitioned by college | NOT BUILT. Required before a second college is opened | — |
| **Auth** | Registration | By college email only (see Campus) | — |
| | Mobile numbers | Not used for sign-up. Adding one to an existing account needs an SMS provider (EXTERNAL INTEGRATION REQUIRED); off by default in production | integration (development outbox) |
| | Email verification, password reset, account recovery | COMPLETE; delivery needs SMTP credentials | integration, E2E |
| | Login, logout, logout all devices | COMPLETE | integration, E2E |
| | Session refresh with rotation and theft detection | COMPLETE | integration, E2E |
| | Session and device list, login activity, new-device alert | COMPLETE | integration, E2E |
| | Lockout, rate limiting, CSRF, secure cookies and headers | COMPLETE | integration |
| | Google sign-in | COMPLETE in code, and limited to addresses on an open college's domain; EXTERNAL INTEGRATION REQUIRED (OAuth client id). Not exercised against Google | none against the real service |
| **Profiles** | View, edit, avatar and cover upload, username change; college, course and year shown to the same college | COMPLETE | integration, E2E |
| | Public / private / blocked / unavailable profile states | COMPLETE | integration, E2E |
| | Follow, unfollow, follow requests, remove follower, mutuals, suggestions | COMPLETE | integration, E2E |
| **Feed** | Following, For You (ranked), Trending; cursor pagination; diversity | COMPLETE | unit, integration, E2E |
| **Posts** | Text, image, video, link, poll, quote; edit; delete; Public / Followers / Only me | COMPLETE | integration, E2E |
| | Hashtags and mentions (extraction, links, notifications, privacy) | COMPLETE | unit, integration, E2E |
| | Like, react, repost, quote, bookmark, share, copy link, hide, report | COMPLETE | integration, E2E |
| | Sensitive-content flag and viewer setting | COMPLETE | unit (feed filter) |
| **Media** | Signed direct upload, progress, type/size validation | COMPLETE | integration, E2E |
| | Image processing (variants, WebP, metadata stripped) | COMPLETE | integration, E2E |
| | Video processing (transcode, poster, streaming layout, duration limits) | COMPLETE; needs ffmpeg on the worker | integration, E2E |
| | Malware scanning | EXTERNAL INTEGRATION REQUIRED (clamd). Adapter implemented; not run against a real daemon. Without it, document attachments are disabled in production | none against a real scanner |
| | CDN delivery | EXTERNAL INTEGRATION REQUIRED (a CDN in front of the media bucket) | — |
| **Stories** | Text, image, video; 24-hour expiry; viewer with progress, pause, next/previous, mute; seen state; reactions; replies; audiences; hide-from list; delete; viewers list | Built, and SWITCHED OFF for the campus beta (`apps/web/src/lib/features.ts`): not in navigation, route answers 404 | integration |
| **Reels** | Vertical feed, autoplay of the visible reel only, pause, mute, like, comment, repost, save, share, follow | Built, and SWITCHED OFF for the campus beta (`apps/web/src/lib/features.ts`): not in navigation, route answers 404 | integration |
| **Discover** | People you may know (same batch, course, department; then friends of friends; then the rest of the college), each with the real reason; trending hashtags and posts; recommendations | COMPLETE | integration, E2E |
| **Search** | Users, posts, hashtags, comments; 11 languages; typo tolerance; pagination | COMPLETE | integration, E2E |
| | Recent searches and clear history | COMPLETE (kept on the device only) | E2E |
| **Comments** | Comment, reply, edit, delete, like, report, restrictions, pagination | COMPLETE | integration, E2E |
| **Bookmarks** | Save, remove, list, collections | COMPLETE | integration, E2E |
| **Messaging** | Direct and group; requests; text, image, video, files, voice notes; reply, react, edit, delete, forward; search; unread counts | COMPLETE (files need a malware scanner in production; voice-note recording is not covered by automated tests) | integration, E2E |
| | Typing, presence, delivered/read receipts, live delivery, reconnect, idempotent send | COMPLETE | integration, E2E |
| **Notifications** | All types, unread counts, mark read, filters, preferences, live updates, no duplicates | COMPLETE | integration, E2E |
| | Web push | COMPLETE in code; EXTERNAL INTEGRATION REQUIRED (VAPID keys). Delivery to a real push service not exercised | subscription endpoints: integration |
| **Identity verification** (government ID; separate from college-email verification) | States, consent, provider abstraction, badge, minimal storage, one-person-one-account | Built, and SWITCHED OFF for the campus beta (`features.identityVerification`) | unit, integration |
| | Development provider | MOCKED by design — DEVELOPMENT ONLY, labelled in the UI, refused in production | unit, integration |
| | Production provider | EXTERNAL INTEGRATION REQUIRED. Gateway adapter implemented and tested against a local stand-in; needs a contracted, authorised provider (and usually a bridge) plus legal review | unit, integration |
| | Business / creator verification (staff review) | COMPLETE | integration |
| **Creator / business** | Account types, badges, insights from real data | Built, and SWITCHED OFF for the campus beta (`features.professionalAccounts`) | integration |
| | Monetisation, subscriptions, promotion, advertising | MISSING by design: architecture and interface only, labelled "Coming soon"; no payment provider | — |
| **Safety** | Reports (6 target types, 10 reasons) | COMPLETE | integration, E2E |
| | Automated rules, moderation queue, decisions, 7 enforcement actions, audit | COMPLETE | unit, integration, E2E |
| | Image / video classification, illegal-imagery hash matching | MISSING — EXTERNAL INTEGRATION REQUIRED | — |
| | Block, mute, restrict (server-enforced) | COMPLETE | integration, E2E |
| **Admin** | Dashboard, users, verification, posts, comments, reports, moderation, suspensions, messages (aggregates), analytics, hashtags, system health, audit logs, configuration, staff; RBAC | COMPLETE | integration, E2E |
| **Settings** | Account, privacy, security, notifications, appearance, verification, data export, sessions, deactivate, delete | COMPLETE | integration, E2E |
| | Interface language | PARTIALLY COMPLETE — the preference is stored, but the interface is English only (no translations exist); the setting says so. Posting and search work in all supported languages | — |
| **Privacy** | Visibility controls, data export, deletion with grace period and erasure, retention jobs, consent records | COMPLETE | integration, E2E |
| | Tagging people in photos, and the "who can tag you" control | MISSING — the preference column exists but there is no tagging feature, so the control is not shown | — |
| | Terms and Privacy pages | STATIC placeholders, marked as such in the UI. LEGAL REVIEW REQUIRED | — |
| **Web** | All routes; light and dark themes; 320–1440 px; loading, empty and error states | COMPLETE | E2E (journeys, responsive sweep at 8 widths) |
| | Accessibility (WCAG 2.1 A/AA automated scan, keyboard, focus, reduced motion) | COMPLETE for automated checks; manual assistive-technology testing not done | E2E |
| | SEO and sharing metadata, robots, sitemap, share image | COMPLETE | E2E (titles), build |
| | Installable PWA, offline fallback page | COMPLETE. The app does not work offline, and says so | build |
| **Platform** | Health, readiness, metrics, structured logs, request ids, trace ids | COMPLETE | integration (headers), manual |
| | Error tracking | COMPLETE in code; EXTERNAL INTEGRATION REQUIRED (DSN). Not exercised against a real tracker | unit |
| | Production builds (API, worker, web) | COMPLETE | built on every E2E run |
| | Container images, production compose, reverse proxy | PARTIALLY COMPLETE — written, **never built or run** (no Docker where they were written) | none |
| | CI workflow | PARTIALLY COMPLETE — written, never executed on a runner | none |
| | Backups | MISSING — to be configured in the target infrastructure; procedure documented | — |
| | Load testing | MISSING — no benchmark has been run | — |

## Development-only implementations

These exist so the product can be run and tested without external accounts. None can run in production: configuration validation refuses to start with them.

| Implementation | Stands in for | In production |
| --- | --- | --- |
| `DevelopmentVerificationProvider` (`VERIFICATION_PROVIDER=mock`) and the `/verify/mock` page | An identity-verification provider | Refused; cannot be constructed |
| Console email provider (`EMAIL_PROVIDER=console`) + development outbox endpoint | SMTP delivery | Refused; outbox route is not registered |
| Console SMS provider (`SMS_PROVIDER=console`) | An SMS gateway | Refused |
| Seed data (`npm run db:seed`) | Real users and content — all fictional, `*.example` addresses | Seed refuses to run |
| MinIO and the local compose file | Managed object storage | Development only |

## Launch checklist

**Infrastructure**

- [ ] Domain, DNS and TLS certificate
- [ ] Managed PostgreSQL 16+ with TLS, automated backups and point-in-time recovery
- [ ] Managed Redis 7+ with persistence and `maxmemory-policy noeviction`
- [ ] Three storage buckets with the access policies in [deployment](deployment/README.md), CORS on `uploads`, versioning on `media` and `private`
- [ ] CDN in front of the media bucket
- [ ] Container images built and scanned; `docker-compose.prod.yml` (or your orchestrator's equivalent) and the proxy configuration exercised in staging
- [ ] Secrets in a secret manager; three distinct random signing secrets; the fingerprint pepper backed up

**Providers**

- [ ] Transactional email over SMTP, with SPF, DKIM and DMARC on the sending domain — **required**
- [ ] Decide: SMS on (provider + DLT registration) or off
- [ ] Decide: identity verification on (authorised provider, contract, bridge, legal review) or off
- [ ] Decide: malware scanning on (clamd) or document attachments off
- [ ] Optional: web push (VAPID keys), error tracking (DSN), Google sign-in (client id)

**The pilot college**

- [ ] `npm run college:setup` run with the email domain the college actually issues to students
- [ ] The college's real city and state, and its real departments and courses, in `scripts/setup-college.ts` (the values there are placeholders)
- [ ] The college knows about, and is comfortable with, a network that verifies its students by their college email

**Before real users**

- [ ] Terms and Privacy Policy replaced with counsel-reviewed text; [compliance checklist](verification/compliance-checklist.md) worked through
- [ ] Community rules, appeals route and a grievance contact published; moderators recruited and given roles
- [ ] First administrator created with `npm run admin:grant`
- [ ] Monitoring and alerts on `/ready`, error rate, latency and queue depth; on-call owner named
- [ ] A backup restored successfully in a drill
- [ ] Penetration test of the staging deployment
- [ ] Load test at the expected launch traffic
- [ ] A plan for image/video moderation at scale

**Every release**

- [ ] `npm run typecheck`, `npm test`, `npm run test:e2e`, `npm run build` all pass
- [ ] Migrations applied by the `migrate` job before the new version starts
- [ ] Smoke checks in [deployment](deployment/README.md#after-deploying)
