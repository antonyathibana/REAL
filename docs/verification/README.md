# Identity verification

REAL can show a "Verified Identity ✓" badge on a profile. Verification is optional for users and optional for a deployment. This document describes what exists, what it stores, and what it takes to turn it on.

## The rules this is built on

1. **REAL never sees identity documents or numbers.** The person completes verification on the provider's own hosted page. Aadhaar numbers, documents, OTPs and biometrics are entered there and never pass through, or are stored by, this platform.
2. **Only an authorised provider.** REAL does not integrate with UIDAI or any government system directly, does not scrape anything, and does not invent provider APIs. A deployment may only connect a provider it has a contract with and that is authorised for the verification method concerned.
3. **The provider decides; the browser is not trusted.** Outcomes are always fetched server-to-server from the provider. Nothing the browser says about a result is believed.
4. **Store the minimum.** A status, the provider's opaque reference, the method name the provider reports, timestamps, and a one-way fingerprint used only to stop one person verifying several personal accounts.
5. **The badge says "Verified" and nothing else.** No document type, no number, no provider name is ever shown publicly.

## Flow

```
user ── consent ──▶ REAL API ── create session ──▶ provider
                       │                             │
                       │◀──── hosted page URL ───────┘
user ◀── redirect ─────┘
user ───────── completes the check on the provider's page ─────────▶ provider
user ◀──────────────── redirect back to REAL ───────────────────────┘
REAL API ── fetch result (server to server) ──▶ provider      (also on a signed webhook)
REAL API ── status + badge ──▶ user
```

States of a verification: `NOT_STARTED` → `PENDING` → `VERIFIED`, or `FAILED` / `RETRY_REQUIRED` / `EXPIRED`. A verified identity that passes its expiry date becomes `EXPIRED` and the badge is removed until the person verifies again. Staff can revoke a badge.

## What is stored

| Table | Contents |
| --- | --- |
| `user_verification` | Status, provider name, the provider's opaque reference id, method name, verified/expiry timestamps, failure code |
| `verification_attempts` | One row per attempt: status, provider session id (opaque), hash of the anti-forgery state, link to the consent record |
| `verification_identity_links` | `HMAC(pepper, provider-issued opaque token)` — unique, so the same person cannot verify a second personal account. It cannot be reversed or matched against another system's data |
| `verification_audit` | Append-only trail of what happened and who did it |
| `consent_records` | That the user consented, to which version of the notice, and when |

Not stored, anywhere: identity numbers, names or dates of birth from documents, document images, OTPs, biometrics, or provider credentials. As a second line of defence, anything written to the audit trail passes through a redactor that removes identity-named keys and Aadhaar/VID-shaped numbers, and the adapter refuses a result whose "opaque token" is a bare 12- or 16-digit number.

## Providers

`VERIFICATION_PROVIDER` selects one implementation of the `VerificationProvider` interface ([packages/verification/src/provider.ts](../../packages/verification/src/provider.ts)):

| Value | Class | Behaviour |
| --- | --- | --- |
| `none` | `DisabledVerificationProvider` | Verification is off. The settings page says identity verification is not available yet; starting it returns `501`. Allowed in production. |
| `mock` | `DevelopmentVerificationProvider` | **DEVELOPMENT ONLY.** A page in this app where a tester picks an outcome and one of three fictional personas. Performs no check and contacts nobody. Labelled "DEVELOPMENT ONLY" in the UI. Cannot be constructed under `NODE_ENV=production`, and production configuration refuses it. |
| `sandbox` | `HostedGatewayVerificationProvider` | The real adapter, pointed at a provider's **test** environment. Refused in production (it would issue test verifications to real users). |
| `production` | `HostedGatewayVerificationProvider` | The real adapter, pointed at a provider's **live** environment. Requires `VERIFICATION_PROVIDER_URL` (https), `VERIFICATION_PROVIDER_KEY` and `VERIFICATION_WEBHOOK_SECRET` (32+ characters). |

Business and creator verification are separate tracks decided by staff in the admin panel; they need no provider. Where identity verification is available they require a verified identity first; where it is off they require a confirmed contact instead.

## The gateway contract

Every licensed provider has its own API. Rather than pretend to know one, the adapter speaks a small, documented HTTP contract. To connect a provider you either use one whose hosted flow matches it, or — more likely — run a thin **bridge** that translates this contract to your contracted provider's API. The bridge is where the provider-specific code and credentials live.

**Create a session**

```
POST {VERIFICATION_PROVIDER_URL}/sessions
Authorization: Bearer {VERIFICATION_PROVIDER_KEY}
Idempotency-Key: {attemptId}

{ "clientReference": "<attempt id>", "type": "IDENTITY", "returnUrl": "https://…/settings/verification/callback?attempt=…&state=…", "locale": "en-IN" }

→ 200/201 { "sessionId": "…", "redirectUrl": "https://…", "expiresAt": "2026-01-01T00:00:00Z" }
```

Only an opaque attempt reference and a return URL are sent. No name, email, phone number or username leaves REAL.

**Read the result**

```
GET {VERIFICATION_PROVIDER_URL}/sessions/{sessionId}
Authorization: Bearer {VERIFICATION_PROVIDER_KEY}

→ 200 { "status": "PENDING" | "VERIFIED" | "FAILED" | "EXPIRED" | "CANCELLED",
        "referenceId": "…",        // VERIFIED (required), FAILED (optional): the provider's transaction reference
        "method": "…",             // VERIFIED (required): as the provider names it
        "verifiedAt": "…", "expiresAt": "…",
        "identityToken": "…",      // VERIFIED: opaque, stable per person. NOT an identity number.
        "failureCode": "…", "retryable": true }   // FAILED
```

Only these fields are read; anything else in the response is ignored and never stored. `redirectUrl` must be `https` in production.

**Webhook** (optional but recommended, so a result arrives even if the user closes the tab)

```
POST {API_URL}/api/v1/verification/webhook
X-Verification-Timestamp: <unix seconds>
X-Verification-Signature: sha256=<hex HMAC-SHA256(VERIFICATION_WEBHOOK_SECRET, "<timestamp>.<raw body>")>

{ "sessionId": "…" }
```

The signature is checked in constant time over the raw bytes; a timestamp more than five minutes old is refused (replay protection). A valid webhook only tells REAL *which* session to look at — the outcome is then fetched with the GET above.

## Before enabling it for real users

1. A signed contract with a provider authorised for the verification method you intend to offer, permitting this use.
2. Legal review of the consent wording (shown before every attempt, and versioned), the provider's data-processing terms, retention, and the Privacy Policy — see the [compliance checklist](compliance-checklist.md).
3. The bridge (if needed), tested in the provider's sandbox with `VERIFICATION_PROVIDER=sandbox` in a **non-production** environment: success, refusal, cancellation, timeout, duplicate identity, webhook replay, provider outage.
4. Confirm the provider can supply a stable opaque per-person token. If it cannot, verification still works but the one-person-one-account rule cannot be enforced.
5. A backed-up `IDENTITY_FINGERPRINT_PEPPER`. Rotating or losing it invalidates the duplicate check and requires everyone to verify again.

## Tests

- Unit: provider contract checks, the development provider, the gateway adapter (requests it sends, how it maps results, what it refuses), webhook signatures, redaction — `packages/verification/src/verification.test.ts`.
- Integration: the whole flow through the API for all three provider modes, including a local HTTP server standing in for the provider — `apps/api/test/verification.test.ts`.
- End-to-end: the user journey in the browser with the development provider — journey 22 in `e2e/journeys.spec.ts`.
