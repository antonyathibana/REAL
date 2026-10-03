# Campus beta: college sign-up, membership and onboarding

REAL is a verified, college-only network. An account exists because a student proved control of an email address on a verified college domain. This page describes how that works, what the server guarantees, and what the first release does and does not include.

The campus beta opens with **one college**. Which one is data, not code: see [Configuring the pilot college](#configuring-the-pilot-college).

## The flow

```
Sign up ─► college email ─► emailed 6-digit code ─► name, username, password ─► department, course, year ─► Home
            (step 1)            (step 2)                  (step 3)                   (onboarding)
```

| Step | Request | What the server does |
| --- | --- | --- |
| 1 | `POST /api/v1/auth/signup/start` `{ email }` | Takes the domain of the address, looks it up in `college_domains`, and requires a verified domain of an active college that is open for registration. Emails a 6-digit code. Nothing is created except a pending sign-up row. |
| 2 | `POST /api/v1/auth/signup/verify` `{ email, code }` | Checks the code and returns a single-use `signupToken`. Still no account. |
| 3 | `POST /api/v1/auth/signup/complete` `{ signupToken, username, displayName, password, acceptTerms }` | Creates the account, verified, with a `STUDENT` membership of the college the address belongs to, and signs it in. |
| Onboarding | `GET` / `POST /api/v1/campus/onboarding` `{ departmentId, courseId, yearOfStudy }` | Lists the departments and courses of the student's own college; records the choice after re-checking every id against that college. The same request, with the same checks, corrects a wrong choice later (Settings → Your campus → Change). |

`GET /api/v1/campus/me` returns the signed-in student's membership (college, department, course, batch, year of study, whether onboarding is done).

There is no other way to create an account. The earlier open registration endpoint (`POST /auth/register`) has been removed, and Google sign-in can only create an account for an address on an open college's domain.

## What the server decides (and a client cannot)

- **The college.** Derived from the confirmed address. No request body can name one: the sign-up and onboarding schemas are strict objects, so a body carrying `collegeId`, `role`, `verified` or any other extra field is rejected with a 400 rather than ignored.
- **The role.** Always `STUDENT` at sign-up, written by the server in the same insert as the account.
- **Verification.** `emailVerifiedAt` is set by the server when the account is created, because the code proved the address. There is no unverified student account.
- **Department, course and year.** Chosen by the student, but each id is looked up inside the student's own college. An id from another college is indistinguishable from one that does not exist.

The database backs this up independently of the code (see `packages/database/prisma/migrations/20261002120000_colleges_campus_membership`):

- a course's department must be in the same college (composite foreign key);
- a batch's course must be in the same college (composite foreign key);
- a membership's department must be in the membership's college, its course in that department, and its batch an intake of that course (composite foreign keys), with `CHECK` constraints so the chain cannot be broken with a `NULL`;
- one membership per account (`UNIQUE (user_id)`), one account per email (`UNIQUE (email)`), one college per domain (`UNIQUE (domain)`).

## The emailed code

| Property | Value | Where |
| --- | --- | --- |
| Length | 6 digits, from a CSPRNG (`crypto.randomInt`) | `packages/auth/src/tokens.ts` |
| Storage | HMAC-SHA-256 keyed with a server secret and bound to the address; the code itself is never stored | `college_signups.code_hash` |
| Lifetime | 10 minutes | `campusConfig.signup.codeTtlMinutes` |
| Wrong guesses | 5, counted before the guess is compared; then the code is burned | `maxAttempts` |
| Replay | A confirmed code cannot be confirmed again; the token it yields creates one account | `verified_at`, `consumed_at` |
| Resend | At most one code per address per 60 seconds, 5 per hour; a new code retires the previous one | `resendCooldownSec`, `maxCodesPerHour` |
| Per-IP limits | 30 code requests and 60 confirmations per 10 minutes | `rateLimits.signupStart`, `signupVerify` |
| Enumeration | For an address on a supported domain the response is the same whether or not it already has an account (an existing account is emailed a pointer to log in instead of a code) | `startSignup` |

All tunables are in `packages/config/src/limits.ts`.

The per-IP limits are deliberately roomy, because a whole campus can sit behind one address (hostel or library Wi-Fi). The limits that stop abuse are the ones on the address and on the code, which changing IP does not get around.

Pending sign-ups are deleted by the worker's daily retention job once they are a day old.

The code is not written to logs or returned by any API. The email job that carries it is removed from the queue as soon as it has been sent. In development and tests, where no email is sent, messages are recorded in the **DEVELOPMENT ONLY** outbox (`GET /api/v1/auth/dev/outbox?to=…`), which is not registered when `NODE_ENV=production`.

## Email privacy

A student's college email is used to prove membership and to sign in. It is returned only to its owner (`GET /auth/me`, Settings). It is not part of any view of another user, and the username is never derived from it: the sign-up screen suggests a username from the student's name, and Google sign-up seeds it from the Google profile name.

A student's email can later be changed only to another address of **their own college**. The change is a request: a 6-digit code goes to the new address, and the account keeps its current, verified email until that code is confirmed. Nothing is written to the account before then, so nobody can claim a mailbox they do not control (and with it stop the real owner from ever signing up). The request answers the same way whether or not the new address already has an account.

## Who can see what

- Nothing about students is public. Every content endpoint requires a session, the web app sends signed-out visitors to the log-in page, and `robots.txt` and the sitemap list only the entry, sign-in, sign-up and legal pages. Profile, post and hashtag pages carry fixed metadata, so no name or text reaches a link preview.
- A profile's college, department, course and year are sent only to students of the same college. A student can hide department, course and year (Settings → Privacy → *Show my department, course and year*); the college is still shown.
- "People you may know" is ordered: same batch, same course, same department, then friends of friends, then the rest of the college. Each suggestion carries the reason it was made, and a classmate reason is never given for someone who has hidden their academic details.

## Years and batches

The student picks a year of study (1…course length). The server stores a **batch** (intake): for a 2nd-year student of a 3-year course in the academic year that began in 2026, the batch is 2025–2028. The year shown is derived from the batch on every read, so it advances each June without anything being rewritten. The rules are pure functions in `packages/types/src/campus.ts`, with unit tests.

## Configuring the pilot college

```sh
npm run db:migrate
npm run college:setup -- --domain yourcollege.ac.in --city "City" --state "State"
```

`scripts/setup-college.ts` creates (or updates) the pilot college, marks the domain verified, opens registration, and creates its departments and courses. It is idempotent.

Before a real launch, check three things in that script, which currently carry placeholder data: the **email domain** must be the one the college actually issues to students, the **city and state** must be the college's own, and the **departments and courses** must be the college's real catalogue.

Registration can be paused without a deploy from Admin → Configuration (`registration.open`), or closed for one college by setting `colleges.registration_open = false`.

### Adding a second college

Sign-up needs no code change: add the college, a verified domain and its catalogue, and set `registration_open`. **Do not do this yet.** The feed, search and discovery are not partitioned by college, so students of two colleges would see each other's posts. That partitioning is the first piece of work before a second campus.

## Home and Communities

The mobile app keeps two deliberately different experiences apart:

- **Home** (`GET /feed/home`) carries **photos and videos only**. It is the For You pipeline restricted to `IMAGE`, `VIDEO` and `REEL` posts, with two extra candidate sources, ranked in this order: people you follow, students of your own college, communities you joined, then the rest of your campus. Apart from people the viewer follows, every Home post comes from the viewer's own college. Text posts, questions and polls never reach Home.
- **Communities** (`/communities`, see [api/README.md](api/README.md#communities)) are Reddit-style discussion spaces inside one college: text posts, questions, polls, links and photos, threaded comments, pinned posts and moderators.

Community rules, all enforced on the server:

- A community belongs to one college. Another college's community is a 404 for every endpoint. `community_members.college_id` has composite foreign keys to both the community and the member's college membership, so a member of another college cannot be stored even by code that skips the API.
- Any verified student can start one (5 a day) and becomes its **owner**. Names are unique per college, ignoring case. The slug is derived from the name and never changes, so shared links survive a rename.
- Reading needs only a campus membership; posting needs joining. Community posts are always `PUBLIC` and cannot be reels.
- **Moderators** (appointed by the owner) and college `MODERATOR` / `COLLEGE_ADMIN` accounts can pin up to 3 posts and remove posts. A removal uses the same `REMOVED` state as platform moderation, is written to the audit log, and the author gets a notice. Platform staff can still restore it.
- When the owner leaves, ownership passes to the longest-serving moderator, or else the longest-standing member.
- There are no up/down votes: the yellow heart is the one reaction everywhere.
- A post by a private account in a community is still visible only to its followers, as everywhere else.

Every campus account carries `badges.student` (verified by college email). The mobile app shows it as the monochrome tick next to a name.

## What the campus beta includes

Sign-up and onboarding as above; profiles; the campus feed (Campus / Following / Trending); posts with photos and polls; comments; likes, reposts, bookmarks; follow, block, mute, report; direct messages; notifications; search; privacy settings; account deletion; moderation and the admin area.

Navigation lists only what exists: Home, Discover, Messages, Notifications, Bookmarks, Profile, Settings.

### Switched off

These exist in the codebase from REAL's earlier, general-purpose design. They are off in the web app, in one place (`apps/web/src/lib/features.ts`), and their routes answer 404:

| Flag | Surface |
| --- | --- |
| `stories` | Story tray, story viewer, story privacy controls |
| `reels` | `/reels` and "post as a reel" |
| `professionalAccounts` | Creator / business account types, `/creator`, `/business` |
| `identityVerification` | Government-ID verification under Settings |

The API behind them is unchanged; the flags only remove them from the student experience.

### Not built

Department groups, events, clubs, opportunities, marketplace, lost and found, notes, and anonymous discussions. They do not appear in navigation. See [campus-mvp.md](campus-mvp.md) for the order they are planned in. Communities exist in the API and the mobile app, but not yet in the web app.

## Branding

The official wordmark is the only logo. `<RealWordmark>` (`apps/web/src/components/brand.tsx`) renders the black file on light surfaces and the white file on dark ones, switched by CSS from the theme set on `<html>` before first paint, so there is no flash and nothing to hydrate. Only the variant for the current theme is downloaded.

The supplied files (`apps/web/public/brand/real-black-wordmark.png`, `real-white-wordmark.png`, 2172×724) are kept untouched. Pages load `real-black-wordmark-480.png` / `real-white-wordmark-480.png`: the same artwork scaled down in proportion by `npm run brand:assets` (10 KB and 23 KB instead of 185 KB and 394 KB). App icons are the white wordmark centred on a dark square, from the same script.

The wordmark is served as a plain static file and deliberately **not** through the Next.js image optimiser. On Next 15.5 an optimised size whose first request is cancelled (a visitor navigating away mid-load) stays unavailable to every later visitor until the server restarts; with the logo on every page that showed up as a missing wordmark and pages that never finished loading. Nothing in the web app uses the optimiser now, and a unit test keeps it that way.

`real-logo.png` is not referenced anywhere. Unit tests in `apps/web/src/components/brand.test.ts` and `packages/config/src/brand.test.ts` fail if a second logo, the icon file, a hand-typed asset path or the image optimiser comes back.
