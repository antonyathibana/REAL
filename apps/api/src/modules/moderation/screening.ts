import { RuleEngine, type Evaluation, type RuleDefinition } from '@app/moderation';
import type { RuleTarget } from '@app/types';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';

/**
 * Synchronous content screening on the write path.
 *
 * The rule engine is pure CPU work over a short text, so running it inline
 * costs well under a millisecond and lets us refuse (REJECT) or hold (HOLD)
 * content before anyone sees it, rather than cleaning up afterwards.
 */

const ENGINE_TTL_MS = 15_000;
let cached: { engine: RuleEngine; loadedAt: number } | null = null;

/** Compiled rules, reloaded from the database at most every few seconds. */
export async function getRuleEngine(): Promise<RuleEngine> {
  if (cached && Date.now() - cached.loadedAt < ENGINE_TTL_MS) return cached.engine;
  const rows = await deps.prisma.moderationRule.findMany({ where: { enabled: true } });
  const engine = new RuleEngine(
    rows.map(
      (r): RuleDefinition => ({
        id: r.id,
        name: r.name,
        type: r.type,
        config: (r.config ?? {}) as Record<string, unknown>,
        action: r.action,
        severity: r.severity,
        appliesTo: r.appliesTo,
        enabled: r.enabled,
      }),
    ),
  );
  if (engine.invalid.length) deps.logger.warn({ invalid: engine.invalid }, 'moderation rules with invalid config were skipped');
  cached = { engine, loadedAt: Date.now() };
  return engine;
}

/** Call after a rule is created, changed or deleted. */
export function invalidateRuleEngine(): void {
  cached = null;
}

export interface ScreenInput {
  kind: RuleTarget;
  text: string;
  authorId: string;
}

/**
 * Evaluate content against the active rules. Throws CONTENT_REJECTED for a
 * REJECT verdict; otherwise returns the evaluation so the caller can hold the
 * content (HOLD) and/or open a case (any hit).
 */
export async function screenContent(input: ScreenInput): Promise<Evaluation> {
  const engine = await getRuleEngine();
  if (engine.size === 0 || input.text.trim() === '') return { hits: [], score: 0, verdict: 'ALLOW' };

  const since = new Date(Date.now() - 3600_000);
  const [author, recent] = await Promise.all([
    deps.prisma.user.findUnique({
      where: { id: input.authorId },
      select: { createdAt: true, profile: { select: { isIdentityVerified: true, isOfficial: true } } },
    }),
    input.kind === 'COMMENT'
      ? deps.prisma.comment.findMany({
          where: { authorId: input.authorId, createdAt: { gte: since } },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: { content: true },
        })
      : input.kind === 'POST'
        ? deps.prisma.post.findMany({
            where: { authorId: input.authorId, createdAt: { gte: since } },
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: { content: true },
          })
        : Promise.resolve([] as { content: string }[]),
  ]);

  const evaluation = engine.evaluate({
    kind: input.kind,
    text: input.text,
    authorAccountAgeDays: author ? (Date.now() - author.createdAt.getTime()) / 86_400_000 : 0,
    authorIsVerified: Boolean(author?.profile?.isIdentityVerified || author?.profile?.isOfficial),
    recentTexts: recent.map((r) => r.content),
  });

  if (evaluation.verdict === 'REJECT') {
    throw Errors.contentRejected('This breaks our community rules and cannot be posted.');
  }
  return evaluation;
}
