# Legal and Compliance Review Checklist

This is an engineering checklist, not legal advice or a statement that REAL complies with any law. Every item below is **LEGAL REVIEW REQUIRED** before a public beta that processes real users' data. Counsel must confirm which rules apply to the operator, service model, locations, and vendors as of launch.

## India and Other Jurisdictions

- [ ] Identify the operating legal entity, establishment locations, users/markets served, and applicable data-protection regimes.
- [ ] Obtain India counsel's assessment of the Digital Personal Data Protection Act, 2023 and applicable rules/notifications, including commencement, notice, consent, data-principal rights, grievance, data-fiduciary, processor, breach, and retention obligations.
- [ ] Assess Information Technology Act/intermediary obligations and applicable IT Rules, including grievance officers, notices, timelines, due diligence, and content moderation duties.
- [ ] Assess children's/minors' requirements. Registration currently self-attests an 18+ minimum; validate age-assurance, parental-consent, and child-data requirements with counsel rather than assuming self-attestation is sufficient.
- [ ] Assess other jurisdictions' privacy, consumer, accessibility, intermediary, and cross-border-transfer rules before serving users there.

## Product Policies and User Rights

- [ ] Replace placeholder Terms and Privacy pages in `apps/web/src/app/terms/page.tsx`, `apps/web/src/app/privacy/page.tsx`, and `apps/web/src/components/legal.tsx` with counsel-reviewed, operationally accurate text.
- [ ] Verify account deletion, scheduled deletion, data export, retention, backups, and deletion from object storage and processors end to end.
- [ ] Publish data categories, purposes, lawful/consent basis, retention periods, recipients/processors, international transfers, contact points, and grievance process.
- [ ] Document cookie/local-storage use, session security, analytics events, and opt-outs. Ensure disclosures match actual collection and network behavior.
- [ ] Review messaging visibility, read receipts, message requests, blocking, reporting, retention, lawful requests, and the implications of any future end-to-end encryption claims.
- [ ] Publish moderation, reporting, appeal, copyright, suspension, and law-enforcement request policies; ensure the operational process can meet published timelines.

## Identity Verification and Third Parties

- [ ] Keep identity verification disabled until an authorized provider and permitted verification method are confirmed.
- [ ] Review provider authorization, contract, subprocessors, security, breach notification, data residency/transfer, deletion, audit rights, and permitted use.
- [ ] Review consent language and hosted-flow disclosures. Minimize retained outcomes and provider references; never retain raw identity documents, identity numbers, OTPs, or biometrics without explicit legal necessity and approval.
- [ ] Document all processors: cloud/database, object storage/CDN, email, SMS, push, error tracking, analytics, and identity verification.
- [ ] Confirm processor agreements and privacy notices are in place before production data is shared.

## Operational Evidence

- [ ] Assign named owners for privacy requests, grievances, content escalation, security incidents, and provider incidents.
- [ ] Test data export, deletion, retention jobs, backup restoration, breach escalation, and user-notification procedures.
- [ ] Obtain written counsel sign-off on the final product behavior and policy documents. Keep the sign-off and version history with the release record.