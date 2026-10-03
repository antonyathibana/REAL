import { extractHashtags, extractMentions, extractUrls } from '@app/types';
import type { RuleAction, RuleHitView, RuleTarget, RuleType } from '@app/types';

/**
 * Automated content checks: a small, configurable rule engine.
 *
 * Rules are data (rows in moderation_rules, editable in the admin panel), so
 * policy can change without a deploy. The engine is pure — give it content,
 * author context and rules, get back hits and a recommended action.
 *
 * Automated checks only FLAG, HOLD or REJECT. Anything punitive against an
 * account (warnings, restrictions, suspensions) is always a human decision.
 */

export interface RuleDefinition {
  id: string;
  name: string;
  type: RuleType;
  config: Record<string, unknown>;
  action: RuleAction;
  /** 1 (low) .. 5 (critical) */
  severity: number;
  appliesTo: readonly string[];
  enabled: boolean;
}

export interface ContentInput {
  kind: RuleTarget;
  text: string;
  authorAccountAgeDays: number;
  authorIsVerified: boolean;
  /** The author's other recent texts, newest first, for duplicate detection. */
  recentTexts?: string[];
}

export type AutomatedVerdict = 'ALLOW' | RuleAction;

export interface Evaluation {
  hits: RuleHitView[];
  /** 0..1 — combined confidence that the content needs attention. */
  score: number;
  /** ALLOW, or the strongest action among the rules that fired. */
  verdict: AutomatedVerdict;
}

export class RuleConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuleConfigError';
  }
}

const MAX_TEXT = 8000;
const ACTION_RANK: Record<AutomatedVerdict, number> = { ALLOW: 0, FLAG: 1, HOLD: 2, REJECT: 3 };

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };

/**
 * Canonical form for matching: compatibility-normalised, lower-cased, with
 * zero-width characters removed and diacritics folded, so trivial evasions
 * ("f r e e", "frée", "fr​ee") still match.
 */
export function normalizeForMatching(text: string): string {
  return text
    .slice(0, MAX_TEXT)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[​-‍⁠﻿]/g, '')
    .toLowerCase();
}

/** Undo common character substitutions ("sc4m" -> "scam"). */
function unleet(normalized: string): string {
  return normalized.replace(/[013457@$!]/g, (ch) => LEET[ch] ?? ch);
}

const SEPARATORS = /[\s.\-_*]+/g;
const SPACED_RUN = /(?<![\p{L}\p{M}\p{N}])(?:\p{L}[\s.\-_*]+){2,}\p{L}(?![\p{L}\p{M}\p{N}])/gu;

/**
 * Letters spelled out with separators ("s c a m", "s.c.a.m"), joined back
 * together. Only these runs are returned, so the looser substring match used
 * on them cannot fire on ordinary prose.
 */
function spelledOutRuns(normalized: string): string {
  return (normalized.match(SPACED_RUN) ?? []).map((run) => run.replace(SEPARATORS, '')).join(' ');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new RuleConfigError(`"${field}" must be a list of strings`);
  }
  return (value as string[]).map((v) => v.trim()).filter(Boolean);
}

function asInt(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RuleConfigError(`"${field}" must be a whole number between ${min} and ${max}`);
  }
  return value;
}

/** Nested quantifiers such as (a+)+ are the usual cause of catastrophic backtracking. */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*[+*{]/;

/**
 * Validate and normalise a rule's config for its type. Throws RuleConfigError
 * with a message suitable for showing to the admin who is editing the rule.
 */
export function validateRuleConfig(type: RuleType, config: Record<string, unknown>): Record<string, unknown> {
  switch (type) {
    case 'KEYWORD': {
      const terms = asStringArray(config.terms, 'terms');
      if (terms.length === 0) throw new RuleConfigError('Add at least one term');
      if (terms.length > 500) throw new RuleConfigError('Use at most 500 terms per rule');
      if (terms.some((t) => t.length < 2 || t.length > 80)) {
        throw new RuleConfigError('Each term must be 2–80 characters long');
      }
      return { terms, wholeWord: config.wholeWord !== false };
    }
    case 'REGEX': {
      const pattern = config.pattern;
      if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > 300) {
        throw new RuleConfigError('"pattern" must be a regular expression of at most 300 characters');
      }
      if (NESTED_QUANTIFIER.test(pattern)) {
        throw new RuleConfigError('Nested quantifiers such as (a+)+ are not allowed (they can hang the server)');
      }
      try {
        new RegExp(pattern, 'iu');
      } catch (err) {
        throw new RuleConfigError(`Invalid regular expression: ${(err as Error).message}`);
      }
      return { pattern };
    }
    case 'LINK_LIMIT':
    case 'MENTION_LIMIT':
    case 'HASHTAG_LIMIT':
      return { max: asInt(config.max, 'max', 0, 100) };
    case 'DUPLICATE_CONTENT':
      return { max: asInt(config.max, 'max', 1, 50) };
    case 'NEW_ACCOUNT_LINK':
      return { maxAccountAgeDays: asInt(config.maxAccountAgeDays, 'maxAccountAgeDays', 1, 365) };
  }
}

type Matcher = (input: ContentInput, normalized: string) => string | null;

function buildMatcher(rule: RuleDefinition): Matcher {
  const config = validateRuleConfig(rule.type, rule.config);
  switch (rule.type) {
    case 'KEYWORD': {
      const terms = (config.terms as string[]).map((t) => normalizeForMatching(t));
      const wholeWord = config.wholeWord as boolean;
      const source = terms.map(escapeRegExp).join('|');
      // Unicode-aware word boundaries: \b does not work for Indic scripts.
      const anywhere = new RegExp(`(?:${source})`, 'u');
      const re = wholeWord ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${source})(?![\\p{L}\\p{M}\\p{N}])`, 'u') : anywhere;
      return (_input, normalized) => {
        const plain = unleet(normalized);
        // A spelled-out run has no reliable word boundaries ("a s c a m"), so
        // it is matched as a substring.
        const match = re.exec(normalized) ?? re.exec(plain) ?? anywhere.exec(spelledOutRuns(plain));
        return match ? `matched term "${match[0]}"` : null;
      };
    }
    case 'REGEX': {
      const re = new RegExp(config.pattern as string, 'iu');
      return (_input, normalized) => (re.test(normalized) ? 'matched pattern' : null);
    }
    case 'LINK_LIMIT': {
      const max = config.max as number;
      return (input) => {
        const n = extractUrls(input.text, 100).length;
        return n > max ? `${n} links (limit ${max})` : null;
      };
    }
    case 'MENTION_LIMIT': {
      const max = config.max as number;
      return (input) => {
        const n = extractMentions(input.text, 100).length;
        return n > max ? `${n} mentions (limit ${max})` : null;
      };
    }
    case 'HASHTAG_LIMIT': {
      const max = config.max as number;
      return (input) => {
        const n = extractHashtags(input.text, 100).length;
        return n > max ? `${n} hashtags (limit ${max})` : null;
      };
    }
    case 'DUPLICATE_CONTENT': {
      const max = config.max as number;
      return (input, normalized) => {
        const fingerprint = normalized.replace(/\s+/g, ' ').trim();
        if (fingerprint.length < 20 || !input.recentTexts?.length) return null;
        const repeats = input.recentTexts.filter(
          (t) => normalizeForMatching(t).replace(/\s+/g, ' ').trim() === fingerprint,
        ).length;
        return repeats >= max ? `same text posted ${repeats + 1} times recently` : null;
      };
    }
    case 'NEW_ACCOUNT_LINK': {
      const maxAge = config.maxAccountAgeDays as number;
      return (input) => {
        if (input.authorIsVerified || input.authorAccountAgeDays > maxAge) return null;
        return extractUrls(input.text, 5).length > 0
          ? `link posted by an account ${Math.floor(input.authorAccountAgeDays)} day(s) old`
          : null;
      };
    }
  }
}

/**
 * Compiled rule set. Compile once (rules change rarely) and evaluate many
 * times; rules with an invalid config are skipped and reported, never fatal.
 */
export class RuleEngine {
  private readonly compiled: { rule: RuleDefinition; match: Matcher }[] = [];
  readonly invalid: { ruleId: string; name: string; error: string }[] = [];

  constructor(rules: RuleDefinition[]) {
    for (const rule of rules) {
      if (!rule.enabled) continue;
      try {
        this.compiled.push({ rule, match: buildMatcher(rule) });
      } catch (err) {
        this.invalid.push({ ruleId: rule.id, name: rule.name, error: (err as Error).message });
      }
    }
  }

  get size(): number {
    return this.compiled.length;
  }

  evaluate(input: ContentInput): Evaluation {
    const normalized = normalizeForMatching(input.text);
    const hits: RuleHitView[] = [];
    let verdict: AutomatedVerdict = 'ALLOW';
    let pass = 1;

    for (const { rule, match } of this.compiled) {
      if (!rule.appliesTo.includes(input.kind)) continue;
      const detail = match(input, normalized);
      if (!detail) continue;
      hits.push({
        ruleId: rule.id,
        name: rule.name,
        type: rule.type,
        action: rule.action,
        severity: rule.severity,
        detail,
      });
      if (ACTION_RANK[rule.action] > ACTION_RANK[verdict]) verdict = rule.action;
      // Independent-evidence combination: each hit removes a share of the doubt.
      pass *= 1 - Math.min(5, Math.max(1, rule.severity)) / 6;
    }
    return { hits, verdict, score: Number((1 - pass).toFixed(4)) };
  }
}

/**
 * Starter rule set installed by the seed script. Term lists are deliberately
 * minimal placeholders: real lists are policy decisions and must be curated
 * (per language) by the trust & safety team in Admin -> Moderation -> Rules.
 */
export const DEFAULT_RULES: Omit<RuleDefinition, 'id'>[] = [
  {
    name: 'Scam and phishing phrases',
    type: 'KEYWORD',
    config: {
      terms: ['guaranteed returns', 'double your money', 'share your otp', 'kyc suspended click', 'lottery winner claim'],
      wholeWord: false,
    },
    action: 'HOLD',
    severity: 4,
    appliesTo: ['POST', 'COMMENT', 'MESSAGE'],
    enabled: true,
  },
  {
    name: 'Requests for identity numbers',
    type: 'REGEX',
    config: { pattern: '(send|share|dm|whatsapp)\\s+(me\\s+)?(your\\s+)?(aadhaar|aadhar|pan|otp|cvv)' },
    action: 'HOLD',
    severity: 5,
    appliesTo: ['POST', 'COMMENT', 'MESSAGE'],
    enabled: true,
  },
  {
    name: 'Excessive links',
    type: 'LINK_LIMIT',
    config: { max: 3 },
    action: 'FLAG',
    severity: 2,
    appliesTo: ['POST', 'COMMENT'],
    enabled: true,
  },
  {
    name: 'Mass mentions',
    type: 'MENTION_LIMIT',
    config: { max: 10 },
    action: 'FLAG',
    severity: 2,
    appliesTo: ['POST', 'COMMENT'],
    enabled: true,
  },
  {
    name: 'Hashtag stuffing',
    type: 'HASHTAG_LIMIT',
    config: { max: 12 },
    action: 'FLAG',
    severity: 1,
    appliesTo: ['POST'],
    enabled: true,
  },
  {
    name: 'Repeated identical content',
    type: 'DUPLICATE_CONTENT',
    config: { max: 3 },
    action: 'HOLD',
    severity: 3,
    appliesTo: ['POST', 'COMMENT'],
    enabled: true,
  },
  {
    name: 'Links from brand-new accounts',
    type: 'NEW_ACCOUNT_LINK',
    config: { maxAccountAgeDays: 2 },
    action: 'FLAG',
    severity: 2,
    appliesTo: ['POST', 'COMMENT'],
    enabled: true,
  },
];
