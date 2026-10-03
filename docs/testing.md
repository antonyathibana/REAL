# Testing

Three levels, each answering a different question.

| Level | Question | Command | Needs |
| --- | --- | --- | --- |
| Unit | Is the logic right? | `npm run test:unit` | Nothing |
| Integration | Does the real API behave correctly against real PostgreSQL, Redis, storage and worker? | `npm run test:integration` | Local services |
| End-to-end | Can a person actually do it in a browser, on a production build? | `npm run test:e2e` | Local services, Chromium (`npx playwright install chromium`) |

`npm test` runs unit and integration together. `npm run typecheck` type-checks every workspace.

None of the suites touch development data: integration tests use a database whose name ends in `_test`, Redis database 1 and `real-test-*` buckets; end-to-end tests use `_e2e`, Redis database 2 and `real-e2e-*` buckets. Both refuse to truncate a database that is not theirs.

## Unit tests — `packages/*/src/**/*.test.ts`

Pure functions, no I/O.

| File | Covers |
| --- | --- |
| `feed/src/feed.test.ts` | Ranking signals, eligibility and safety filters, author diversity, trending score |
| `moderation/src/moderation.test.ts` | Rule engine (keywords, patterns, limits, duplicates), enforcement planning, case priority |
| `verification/src/verification.test.ts` | Provider contract, the development provider, the gateway adapter (session, result mapping, refusal of raw identity numbers, webhook signatures), redaction, status logic |
| `auth/src/auth.test.ts` | Password hashing and policy, access tokens, CSRF tokens, permissions |
| `types/src/text.test.ts` | Hashtag and mention extraction across Indian scripts, sanitising, URL safety; sign-up and onboarding bodies refuse a college, role or verified flag |
| `types/src/campus.test.ts` | College email parsing (domain taken after the last `@`, `+tag` aliases refused), academic years, batches and year of study |
| `database/src/contracts.test.ts` | Schema invariants (enums, relations, indexes) the code relies on |
| `config/src/env.test.ts` | Environment validation, including what production accepts and refuses |
| `config/src/brand.test.ts` | WCAG contrast of every text/background pair in the colour system, both themes; the wordmark files exist and are real transparent 3:1 PNGs |
| `apps/web/src/components/brand.test.ts` | The wordmark is the only logo and is rendered only through `<RealWordmark>`; the entry page needs no data and carries nothing extra; navigation links only to pages that exist |
| `observability/src/observability.test.ts` | Error reporting (what is and is not sent), trace-context parsing |

## Integration tests — `apps/api/test/*.test.ts`

The harness ([test/support/harness.ts](../apps/api/test/support/harness.ts)) boots the real Express app, the real Socket.IO gateway and the real job processors in one process. **Nothing is mocked**: emails and SMS go to the development outbox that the tests read back; identity verification uses the development provider, the disabled provider, and the real gateway adapter against a local HTTP server that plays the provider.

| File | Covers |
| --- | --- |
| `campus.test.ts` | Which college an address belongs to (verified, active, open domains only; look-alike domains and `+tag` aliases refused); the one-time code (hashed at rest, expiry, replay, five guesses even under parallel requests, per-address and per-client throttling); account creation only from a confirmed code, once, with college, role and verified state set by the server; identical answers for existing accounts; email changes only within the college and only once confirmed; onboarding against the student's own college, with every cross-college and out-of-range choice refused; the database constraints themselves; email privacy across every response about another student; academic details by college and by privacy setting; nothing readable signed out; "people you may know" order and reasons |
| `auth.test.ts` | College-email sign-up end to end, email and mobile codes on an existing account, login by username/email, refresh-token rotation and reuse detection, logout and logout-all, session list, lockout, rate limiting, password reset/change/recovery, CSRF, security headers |
| `profiles-graph.test.ts` | Profile editing, username changes, settings; follow/unfollow, follow requests, remove follower; private accounts; block, mute, restrict; suggestions |
| `posts.test.ts` | Text posts, polls, quotes, visibility, edit window, delete; likes, reactions, reposts, shares, hide; mentions and their privacy; comments, replies, comment restrictions; bookmarks and collections; view counts |
| `feed-discovery.test.ts` | Following / For You / Trending feeds, cursor pagination, diversity; Explore; hashtags; search in eleven languages, typo tolerance, hostile input, privacy |
| `media.test.ts` | Direct upload, image variants, metadata stripping, avatar/cover, rejection of disguised and corrupt files, private attachments; video transcode, poster, streaming layout, reel publication, duration limits |
| `stories.test.ts` | Create, tray, views, reactions, replies, audiences and hidden lists, expiry, deletion, image stories |
| `messaging.test.ts` | Direct and group conversations, requests, permissions, idempotent sends, reply/react/edit/delete/forward, search, pagination; WebSocket auth, live delivery, typing, receipts, presence, isolation |
| `verification.test.ts` | Full verification flow, consent, duplicate identity, expiry; business/creator applications and staff decisions; disabled mode; gateway adapter with signed webhooks, provider failures |
| `moderation-admin.test.ts` | Reports on every target and reason; queue → review → decision → action → audit; every enforcement type; automated rules; RBAC for every admin endpoint and role; live role revocation |
| `account-notifications.test.ts` | Notifications (list, unread, read, filters, preferences), push subscriptions; creator insights; billing status; deactivate/reactivate; delete with grace period and erasure; data export; email-only and no-scanner modes |

Notes for writing more:

- Use `signedIn(ctx)` for a ready-made user with a bearer session, `browser(ctx)` when cookies and CSRF are the thing under test.
- `signedIn(ctx, { college, academic })` makes a student of a college from `createCollege()`. Nothing about students is readable signed out, so `stranger(ctx)` — a signed-in student unconnected to anyone — is who to ask "what does someone else see?"; `anonymous(ctx)` is for proving a 401.
- Background work is asynchronous: wait with `eventually(...)`, never `sleep`.
- Send requests through the harness clients, which target the harness's own `127.0.0.1` server. Giving supertest the Express app directly opens a wildcard ephemeral port per request, which another local program can intercept.

## End-to-end tests — `e2e/*.spec.ts`

Playwright starts a complete isolated stack ([e2e/support/env.ts](../e2e/support/env.ts)): the API after preparing an empty database, the worker, and a **production build** of the web app — so the tests exercise what would be deployed, including the Content-Security-Policy.

| File | Covers |
| --- | --- |
| `journeys.spec.ts` | The 29 core journeys, in order, as one student's story: sign up with a college email (other domains, a closed college and `+tag` aliases refused) → confirm the emailed code and create the account → onboarding → log out and in → profile → follow → text post → image upload → processed image → like → comment → reply → repost → bookmark → search → hashtag → discover classmates → campus identity on a profile, email nowhere → hide academic details → only campus-beta features reachable → messaging (live) → notifications → the server decides college, role and verification (tampered requests refused, nothing readable signed out) → report → block → admin moderation → logout → session refresh → password reset |
| `more.spec.ts` | Edit/delete post and comment, followers-only posts, recent searches, theme persistence, private account approval, sessions and log-out-everywhere, the phone layout, deactivate/reactivate, data export, delete with grace period |
| `accessibility.spec.ts` | axe-core WCAG 2.1 A/AA scan of every main screen, and of each sign-up and onboarding step including its error states, in light and dark themes; dialog focus trapping; keyboard-only use; skip link; reduced motion |
| `responsive.spec.ts` | Every main screen, and onboarding, at 320, 375, 390, 430, 768, 1024, 1280 and 1440 px, with content chosen to stress the layout (long unbroken words, long links, Indic text): no sideways scrolling, nothing off screen or clipped, no broken images, clean console |
| `public.spec.ts` | The entry page is exactly the wordmark, one line, two actions and the legal links, makes no API request and renders without JavaScript; everything about students is behind sign-in; the black wordmark in the light theme and the white one in the dark theme, undistorted, with the icon file never requested; no hydration errors; page weight |

The suite creates its own colleges ([e2e/support/prepare.ts](../e2e/support/prepare.ts)): a pilot that is open for sign-up and a second, closed one that the tests try to cross into. Students are signed up through the real code-by-email flow, reading the code from the DEVELOPMENT ONLY outbox.

Every journey also asserts that the browser console stayed clean.

Iterating on a spec without restarting the stack each time:

```sh
npm run e2e:stack                              # terminal 1: keeps the stack up
E2E_REUSE=1 npx playwright test e2e/more.spec.ts   # terminal 2
```

On failure Playwright keeps a screenshot and a trace in `test-results/` (`npx playwright show-trace <trace.zip>`).

## What is not covered by automation

- The container images, `docker-compose.prod.yml` and the nginx configuration (no Docker was available where they were written).
- Real email, SMS, web-push and identity-provider delivery: these need the provider's credentials and are replaced by development implementations in tests. The adapters' request/response handling *is* tested against local stand-ins.
- Load and performance. No benchmark has been run; the scaling notes in [architecture.md](architecture.md) are design intent, not measurements.
- Browsers other than Chromium, and assistive technology with real users. The axe scan is a floor.
