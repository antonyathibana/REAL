# Moderation

How content and accounts are reported, reviewed and acted on.

```
user report ─┐
             ├─▶ case in the queue ─▶ human review ─▶ decision ─▶ enforcement ─▶ audit log
automated  ──┘        (prioritised)     (staff)                    (actions)
checks
```

## Reports

Any member with a confirmed contact can report a **post, comment, account, profile, message or video**, with one of ten reasons — spam, harassment, hate, violence, sexual content, impersonation, fraud, misinformation, copyright, other — and optional details.

- One report per person per target; a second attempt says "you have already reported this".
- You cannot report your own content. A message can only be reported by someone who can read it.
- The reported account is **never told who reported it**.
- Reporters can see the status of their reports (`open → in review → resolved / dismissed`).
- Reports on the same target join one **case**, so reviewers see everything together.

## Automated checks

Every post, comment, message and profile edit is screened against the rule set before it is saved ([packages/moderation/src/rules.ts](../packages/moderation/src/rules.ts)). Rules are managed in **Admin → Moderation → Automated rules** (permission `moderation.rules`).

| Rule type | Matches |
| --- | --- |
| Keyword list / Pattern | Listed phrases or a regular expression |
| Too many links / mentions / hashtags | More than a configured number |
| Repeated identical content | The same text posted several times in a short period |
| Links from new accounts | Links posted by unverified accounts younger than N days |

Each rule has an action:

- **Flag** — the content is published and a case is opened for review.
- **Hold** — the content is saved but visible only to its author ("Under review") until a reviewer decides.
- **Reject** — the content is refused with an explanation.

The seed installs a starter set (scam phrases, requests for identity numbers or OTPs, link spam). These are text rules only: **there is no image or video classifier and no hash-matching for illegal imagery**. A public service needs both through a specialist provider; the `moderation.check` job is where such a check would be added.

## The queue

**Admin → Moderation → Review queue** (permission `moderation.review`) lists open cases, highest priority first. Priority rises with the number of distinct reporters, the severity of the reasons and of any automated flags, and the target's prior strikes.

- At **3** distinct reports a case is escalated.
- At **8** distinct reports the content is **hidden automatically** pending review (status `HELD`) — it is not removed; a person still decides.

Opening a case shows the content as it was when reported (a snapshot, so later edits cannot hide it), every report with its details, automated flags, and the account's history of previous actions.

## Decisions and enforcement

A reviewer takes the case, chooses **Breaks the rules** or **No violation**, and must write a reason.

For a violation, one or more actions:

| Action | Effect |
| --- | --- |
| Warning | A notice to the account; counts as a strike |
| Remove content | The post or comment is taken down for everyone |
| Restrict commenting | Cannot comment for N days; can still post |
| Restrict account | Cannot post, comment or message for N days; can still read |
| Temporary suspension | Signed out everywhere and cannot sign in for N days; profile hidden |
| Permanent suspension | As above, with no end date; can be lifted by staff |
| Ban | Permanent; the account cannot be used |

"No violation" dismisses the reports and restores content that was hidden automatically.

The account receives a moderation notice (in-app, and by email for suspensions). Restrictions and temporary suspensions end on schedule without staff action. Suspensions can be lifted early in **Admin → Suspensions** with a reason.

Staff with `content.remove` can also remove or restore a post or comment directly, and staff with `users.suspend` can suspend an account directly — each requires a written reason.

## Audit

Every step is recorded and cannot be edited:

- `moderation_actions` — each enforcement action: what, against whom, by which staff member, why, and until when. Shown in **Action history**.
- `audit_logs` — case assignments and decisions, rule changes, direct removals, suspensions and lifts, with the actor, request id and time. Shown in **Admin → Audit logs** (permission `audit.view`).

## Roles

| Role | Can |
| --- | --- |
| Moderator | Review cases, remove content, view users and reports, manage hashtags |
| Support | View users (including contact details), verification, content, reports — no enforcement |
| Analyst | Dashboards, analytics, system health |
| Admin | Everything above, plus suspend, decide verification applications, manage rules, lift suspensions, view audit logs and configuration |
| Super admin | Everything, including changing configuration and managing staff |

Permissions are checked by the API on every request against the role stored in the database. Staff see message **volumes** only — never message content or who is talking to whom — unless a message has been reported, in which case the reported message is part of that case.

## What a member can do for themselves

- **Block** — the blocked account cannot see your profile, posts or stories, follow you, message you, or mention you; existing follows are removed both ways; they are not told.
- **Mute** — their posts and stories leave your feeds and they stop generating notifications for you; they cannot tell.
- **Restrict** — their comments on your posts are visible only to them, and their messages arrive as requests.
- **Hide a post / Not interested** — removes it from your feeds and teaches the ranking.
- Control who can message, mention, tag and comment (everyone / followers / nobody), make the account private, and hide stories from specific people.

## Before launch

Decide and publish: the community rules reviewers apply, an appeals route, response-time targets, who handles legal requests and copyright notices, and how many reviewers are needed for those targets. The tooling supports the workflow; the policy and the people are yours to supply.
