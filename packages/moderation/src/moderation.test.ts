import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, RuleConfigError, RuleEngine, normalizeForMatching, validateRuleConfig, type ContentInput, type RuleDefinition } from './rules';
import { EnforcementError, REASON_SEVERITY, casePriority, planEnforcement, shouldAutoHide, suggestEscalation } from './workflow';

let nextId = 0;
const rule = (overrides: Partial<RuleDefinition>): RuleDefinition => ({
  id: `rule-${(nextId += 1)}`,
  name: 'test rule',
  type: 'KEYWORD',
  config: { terms: ['badword'] },
  action: 'FLAG',
  severity: 3,
  appliesTo: ['POST', 'COMMENT', 'MESSAGE', 'PROFILE'],
  enabled: true,
  ...overrides,
});

const content = (text: string, overrides: Partial<ContentInput> = {}): ContentInput => ({
  kind: 'POST',
  text,
  authorAccountAgeDays: 100,
  authorIsVerified: false,
  ...overrides,
});

describe('RuleEngine', () => {
  it('allows clean content', () => {
    const result = new RuleEngine([rule({})]).evaluate(content('a perfectly ordinary post about chai'));
    expect(result).toEqual({ hits: [], score: 0, verdict: 'ALLOW' });
  });

  it('matches keywords regardless of case, accents and zero-width tricks', () => {
    const engine = new RuleEngine([rule({ config: { terms: ['free money'] }, action: 'HOLD' })]);
    expect(engine.evaluate(content('Get FREE MONEY now')).verdict).toBe('HOLD');
    expect(engine.evaluate(content('get frée möney now')).verdict).toBe('HOLD');
    expect(engine.evaluate(content('get fr​ee mon‍ey now')).verdict).toBe('HOLD');
  });

  it('sees through simple character substitution and spacing', () => {
    const engine = new RuleEngine([rule({ config: { terms: ['scam'] } })]);
    expect(engine.evaluate(content('this is a sc4m')).hits).toHaveLength(1);
    expect(engine.evaluate(content('this is a s c a m')).hits).toHaveLength(1);
    expect(engine.evaluate(content('total s.c.a.m honestly')).hits).toHaveLength(1);
  });

  it('spelled-out matching does not fire on ordinary prose', () => {
    const engine = new RuleEngine([rule({ config: { terms: ['scam'] } })]);
    expect(engine.evaluate(content('this is camera scampi season')).hits).toHaveLength(0);
    expect(engine.evaluate(content('i s it a cat or a dog')).hits).toHaveLength(0);
  });

  it('whole-word matching does not fire inside longer words', () => {
    const whole = new RuleEngine([rule({ config: { terms: ['ass'], wholeWord: true } })]);
    expect(whole.evaluate(content('a first class assessment')).hits).toHaveLength(0);
    expect(whole.evaluate(content('what an ass')).hits).toHaveLength(1);
    const partial = new RuleEngine([rule({ config: { terms: ['ass'], wholeWord: false } })]);
    expect(partial.evaluate(content('a first class assessment')).hits).toHaveLength(1);
  });

  it('matches keywords in Indic scripts with correct word boundaries', () => {
    const engine = new RuleEngine([rule({ config: { terms: ['धोखा'] } })]);
    expect(engine.evaluate(content('यह एक धोखा है')).hits).toHaveLength(1);
    expect(engine.evaluate(content('यह ठीक है')).hits).toHaveLength(0);
  });

  it('evaluates regular-expression rules', () => {
    const engine = new RuleEngine([rule({ type: 'REGEX', config: { pattern: '(share|send)\\s+(your\\s+)?otp' }, action: 'HOLD', severity: 5 })]);
    expect(engine.evaluate(content('please SEND your OTP')).verdict).toBe('HOLD');
    expect(engine.evaluate(content('never share passwords')).verdict).toBe('ALLOW');
  });

  it('counts links, mentions and hashtags against limits', () => {
    const engine = new RuleEngine([
      rule({ name: 'links', type: 'LINK_LIMIT', config: { max: 1 } }),
      rule({ name: 'mentions', type: 'MENTION_LIMIT', config: { max: 2 } }),
      rule({ name: 'tags', type: 'HASHTAG_LIMIT', config: { max: 2 } }),
    ]);
    const result = engine.evaluate(content('https://a.example https://b.example @one1 @two2 @three3 #a1 #b1 #c1'));
    expect(result.hits.map((h) => h.name).sort()).toEqual(['links', 'mentions', 'tags']);
    expect(engine.evaluate(content('https://a.example @one1 #a1')).hits).toHaveLength(0);
  });

  it('detects repeated identical content', () => {
    const engine = new RuleEngine([rule({ type: 'DUPLICATE_CONTENT', config: { max: 2 }, action: 'HOLD' })]);
    const text = 'Buy followers at the best price today!!!';
    expect(engine.evaluate(content(text, { recentTexts: [text, 'something else'] })).verdict).toBe('ALLOW');
    expect(engine.evaluate(content(text, { recentTexts: [text, `  ${text.toUpperCase()}  `] })).verdict).toBe('HOLD');
    expect(engine.evaluate(content('ok', { recentTexts: ['ok', 'ok', 'ok'] })).verdict).toBe('ALLOW'); // too short to judge
  });

  it('flags links from brand-new, unverified accounts only', () => {
    const engine = new RuleEngine([rule({ type: 'NEW_ACCOUNT_LINK', config: { maxAccountAgeDays: 2 } })]);
    const link = 'look https://example.org';
    expect(engine.evaluate(content(link, { authorAccountAgeDays: 0.5 })).hits).toHaveLength(1);
    expect(engine.evaluate(content(link, { authorAccountAgeDays: 30 })).hits).toHaveLength(0);
    expect(engine.evaluate(content(link, { authorAccountAgeDays: 0.5, authorIsVerified: true })).hits).toHaveLength(0);
    expect(engine.evaluate(content('no link here', { authorAccountAgeDays: 0.5 })).hits).toHaveLength(0);
  });

  it('only applies a rule to the content kinds it targets', () => {
    const engine = new RuleEngine([rule({ appliesTo: ['COMMENT'] })]);
    expect(engine.evaluate(content('badword', { kind: 'POST' })).hits).toHaveLength(0);
    expect(engine.evaluate(content('badword', { kind: 'COMMENT' })).hits).toHaveLength(1);
  });

  it('ignores disabled rules', () => {
    expect(new RuleEngine([rule({ enabled: false })]).evaluate(content('badword')).verdict).toBe('ALLOW');
  });

  it('the strongest action wins and the score combines independent hits', () => {
    const engine = new RuleEngine([
      rule({ name: 'flag', config: { terms: ['alpha'] }, action: 'FLAG', severity: 2 }),
      rule({ name: 'hold', config: { terms: ['beta'] }, action: 'HOLD', severity: 3 }),
      rule({ name: 'reject', config: { terms: ['gamma'] }, action: 'REJECT', severity: 5 }),
    ]);
    const one = engine.evaluate(content('alpha'));
    const two = engine.evaluate(content('alpha beta'));
    const three = engine.evaluate(content('alpha beta gamma'));
    expect([one.verdict, two.verdict, three.verdict]).toEqual(['FLAG', 'HOLD', 'REJECT']);
    expect(two.score).toBeGreaterThan(one.score);
    expect(three.score).toBeGreaterThan(two.score);
    expect(three.score).toBeLessThanOrEqual(1);
  });

  it('skips a rule with a broken config instead of failing everything', () => {
    const engine = new RuleEngine([rule({ name: 'broken', type: 'REGEX', config: { pattern: '([' } }), rule({ name: 'good' })]);
    expect(engine.invalid.map((i) => i.name)).toEqual(['broken']);
    expect(engine.size).toBe(1);
    expect(engine.evaluate(content('badword')).hits).toHaveLength(1);
  });

  it('the starter rule set is valid and catches the obvious cases', () => {
    const engine = new RuleEngine(DEFAULT_RULES.map((r, i) => ({ ...r, id: `default-${i}` })));
    expect(engine.invalid).toEqual([]);
    expect(engine.evaluate(content('Please share your OTP to claim the prize')).verdict).toBe('HOLD');
    expect(engine.evaluate(content('send me your aadhaar', { kind: 'MESSAGE' })).verdict).toBe('HOLD');
    expect(engine.evaluate(content('Lovely evening at the beach #sunset')).verdict).toBe('ALLOW');
  });
});

describe('validateRuleConfig', () => {
  it('normalises valid configs', () => {
    expect(validateRuleConfig('KEYWORD', { terms: [' spam ', ''] })).toEqual({ terms: ['spam'], wholeWord: true });
    expect(validateRuleConfig('LINK_LIMIT', { max: 3 })).toEqual({ max: 3 });
  });

  it.each([
    ['KEYWORD', {}],
    ['KEYWORD', { terms: [] }],
    ['KEYWORD', { terms: ['a'] }],
    ['REGEX', { pattern: '' }],
    ['REGEX', { pattern: '([' }],
    ['LINK_LIMIT', { max: -1 }],
    ['LINK_LIMIT', { max: 1.5 }],
    ['NEW_ACCOUNT_LINK', {}],
  ] as const)('rejects %s %o', (type, config) => {
    expect(() => validateRuleConfig(type, config as Record<string, unknown>)).toThrow(RuleConfigError);
  });

  it('refuses patterns prone to catastrophic backtracking', () => {
    expect(() => validateRuleConfig('REGEX', { pattern: '(a+)+$' })).toThrow(/Nested quantifiers/);
    expect(() => validateRuleConfig('REGEX', { pattern: '(\\w*)*x' })).toThrow(/Nested quantifiers/);
  });

  it('normalisation is bounded for very long input', () => {
    expect(normalizeForMatching('x'.repeat(100_000)).length).toBeLessThanOrEqual(8000);
  });
});

describe('queue priority', () => {
  const base = { reasons: ['SPAM' as const], reportCount: 1, autoScore: 0, targetFollowers: 10 };

  it('more severe reasons, more reporters, higher scores and more reach all raise priority', () => {
    const p = casePriority(base);
    expect(casePriority({ ...base, reasons: ['VIOLENCE'] })).toBeGreaterThan(p);
    expect(casePriority({ ...base, reportCount: 12 })).toBeGreaterThan(p);
    expect(casePriority({ ...base, autoScore: 0.9 })).toBeGreaterThan(p);
    expect(casePriority({ ...base, targetFollowers: 2_000_000 })).toBeGreaterThan(p);
  });

  it('uses the worst reason reported and stays within 0..100', () => {
    expect(casePriority({ ...base, reasons: ['OTHER', 'HATE'] })).toBe(casePriority({ ...base, reasons: ['HATE'] }));
    const max = casePriority({ reasons: ['VIOLENCE'], reportCount: 10_000, autoScore: 1, targetFollowers: 1e9 });
    expect(max).toBeLessThanOrEqual(100);
    expect(casePriority({ reasons: [], reportCount: 0, autoScore: 0, targetFollowers: 0 })).toBe(0);
  });

  it('every report reason has a severity', () => {
    expect(Object.values(REASON_SEVERITY).every((s) => s >= 1 && s <= 5)).toBe(true);
  });

  it('content is auto-hidden on a HOLD verdict or once enough people report it', () => {
    expect(shouldAutoHide(1, 'HOLD')).toBe(true);
    expect(shouldAutoHide(1, 'FLAG')).toBe(false);
    expect(shouldAutoHide(7, 'ALLOW')).toBe(false);
    expect(shouldAutoHide(8, 'ALLOW')).toBe(true);
  });
});

describe('planEnforcement', () => {
  const target = { hasContent: true, hasUser: true };

  it('orders effects so the least reversible comes last', () => {
    const steps = planEnforcement([{ type: 'TEMPORARY_SUSPENSION', durationDays: 3 }, { type: 'WARNING' }, { type: 'CONTENT_REMOVAL' }], target);
    expect(steps.map((s) => s.kind)).toEqual(['REMOVE_CONTENT', 'WARN', 'SUSPEND']);
  });

  it('applies default durations and keeps explicit ones', () => {
    const [restriction] = planEnforcement([{ type: 'COMMENT_RESTRICTION' }], target);
    expect(restriction).toMatchObject({ kind: 'RESTRICT', restriction: 'COMMENT', days: 7 });
    const [suspension] = planEnforcement([{ type: 'TEMPORARY_SUSPENSION', durationDays: 30 }], target);
    expect(suspension).toMatchObject({ kind: 'SUSPEND', suspension: 'TEMPORARY', days: 30 });
    const [ban] = planEnforcement([{ type: 'USER_BAN' }], target);
    expect(ban).toMatchObject({ suspension: 'BAN', days: null });
  });

  it('rejects contradictory or impossible combinations', () => {
    expect(() => planEnforcement([{ type: 'TEMPORARY_SUSPENSION' }, { type: 'USER_BAN' }], target)).toThrow(EnforcementError);
    expect(() => planEnforcement([{ type: 'CONTENT_REMOVAL' }], { hasContent: false, hasUser: true })).toThrow(/no content/);
    expect(() => planEnforcement([{ type: 'WARNING' }], { hasContent: true, hasUser: false })).toThrow(/no account/);
  });

  it('suggests escalation from prior strikes (advisory only)', () => {
    expect(suggestEscalation(0)).toBeNull();
    expect(suggestEscalation(1)).toBe('ACCOUNT_RESTRICTION');
    expect(suggestEscalation(3)).toBe('TEMPORARY_SUSPENSION');
    expect(suggestEscalation(9)).toBe('PERMANENT_SUSPENSION');
  });
});
