/**
 * REAL's emotional message engine: which chat messages earn a celebration.
 *
 * Pure TypeScript (no React Native), so it is unit-tested in
 * reactions.test.ts and behaves identically on every device. Because the
 * decision depends only on the message text, the sender and the receiver
 * reach the same answer and see the same moment.
 *
 * Rules:
 *  - A reaction fires only when the message is mostly the expression itself
 *    ("Love it!", "So stoked"), not when a phrase is buried in a long message.
 *  - Negated phrases never fire ("not awesome", "don't love it").
 *  - When several match, ONE dominant reaction wins: by category
 *    (love > celebration > joy > excitement > warmth > approval), then by how
 *    much of the message it covers.
 */

export type ReactionId =
  | 'LOVE_IT'
  | 'AWESOME'
  | 'YAY'
  | 'HURRAY'
  | 'WOOHOO'
  | 'GLAD'
  | 'HAPPY'
  | 'HYPED'
  | 'PUMPED'
  | 'THRILLED'
  | 'SWEET'
  | 'NICE'
  | 'LOVELY'
  | 'WONDERFUL'
  | 'AMAZING'
  | 'VIBING'
  | 'WHOLESOME'
  | 'STOKED'
  | 'BESTIE'
  | 'BLESSED';

export type ReactionCategory = 'love' | 'celebration' | 'joy' | 'excitement' | 'warmth' | 'approval';

/** The visual recipe; rendered by components/reactions/ReactionEffect.tsx. */
export type EffectKind =
  | 'heartSprinkle'
  | 'starburst'
  | 'confetti'
  | 'celebrationBurst'
  | 'energyBurst'
  | 'warmGlow'
  | 'sunshine'
  | 'bouncingEnergy'
  | 'pulseRings'
  | 'sparkleBurst'
  | 'heartSparkles'
  | 'checkBurst'
  | 'petalSparkle'
  | 'haloBurst'
  | 'starExpansion'
  | 'wave'
  | 'heartCluster'
  | 'upwardBurst'
  | 'twoHearts'
  | 'haloSparkle';

/** Ionicons glyph shown at the centre of the effect and next to the message. */
export type ReactionGlyph = 'heart' | 'star' | 'sparkles' | 'checkmark' | 'sunny' | 'trophy' | 'flash' | 'pulse' | 'radio-button-on';

export interface ReactionDef {
  id: ReactionId;
  category: ReactionCategory;
  /** Whole-phrase patterns, matched against normalised text (lowercase, letters, digits, spaces, apostrophes). */
  triggers: RegExp[];
  effect: EffectKind;
  glyph: ReactionGlyph;
  /** Whole moment, burst plus sprinkle. At least 3 seconds, so it is noticed and shared. */
  durationMs: number;
  /** Read by screen readers when the moment plays. */
  label: string;
  /** Everyday forms that only count when written with "!" ("Yes!" celebrates; "yes" just answers). */
  needsExclamation?: RegExp[];
}

const CATEGORY_RANK: Record<ReactionCategory, number> = {
  love: 0,
  celebration: 1,
  joy: 2,
  excitement: 3,
  warmth: 4,
  approval: 5,
};

/** Optional softeners around an expression that keep it "the whole message". */
const LEAD = String.raw`(?:(?:oh|omg|wow|aw+|yes|so|that'?s|that is|this is|it'?s|you'?re|you are|we'?re|we are|i'?m|i am|just|really|absolutely|totally|very|super|truly|feeling|honestly|so so)\s+)*`;
const TAIL = String.raw`(?:\s+(?:so much|a lot|too|man|bro|dude|guys|all|everyone|for you|for this|for that|to hear that|to hear|really|tho|though|lol|haha|ha))*`;

function phrase(core: string): RegExp {
  return new RegExp(String.raw`^${LEAD}${core}${TAIL}$`);
}

export const REACTIONS: ReactionDef[] = [
  {
    id: 'LOVE_IT',
    category: 'love',
    triggers: [phrase(String.raw`(?:i\s+)?(?:love|luv)\s+(?:it|this|that|you|u|ya|this so much)`), phrase(String.raw`love\s+love\s+love(?:\s+it)?`)],
    effect: 'heartSprinkle',
    glyph: 'heart',
    durationMs: 3600,
    label: 'Love it',
  },
  {
    id: 'BESTIE',
    category: 'love',
    triggers: [phrase(String.raw`(?:(?:thanks|thank you|ty|love you|ily)\s+)?(?:the\s+)?best(?:ie|y|est friend)`)],
    effect: 'twoHearts',
    glyph: 'heart',
    durationMs: 3300,
    label: 'Bestie',
  },
  {
    id: 'HURRAY',
    category: 'celebration',
    triggers: [phrase(String.raw`(?:hur+a+y+|hoor+a+y+|hip hip hur+a+y+)`), phrase(String.raw`we did it`), phrase(String.raw`finally`), phrase(String.raw`victory`)],
    effect: 'celebrationBurst',
    glyph: 'trophy',
    durationMs: 3400,
    label: 'Hurray',
    needsExclamation: [/^finally$/],
  },
  {
    id: 'WOOHOO',
    category: 'celebration',
    triggers: [phrase(String.raw`(?:woo+(?:\s*hoo+)?|wo{3,})`), phrase(String.raw`let'?s\s+(?:go+|gooo+)`)],
    effect: 'energyBurst',
    glyph: 'flash',
    durationMs: 3200,
    label: 'Woohoo',
  },
  {
    id: 'YAY',
    category: 'joy',
    triggers: [phrase(String.raw`(?:ya+y+|ye+s+|yes+s)`)],
    effect: 'confetti',
    glyph: 'sparkles',
    durationMs: 3400,
    label: 'Yay',
    needsExclamation: [/^yes$/],
  },
  {
    id: 'HAPPY',
    category: 'joy',
    triggers: [phrase(String.raw`happy`), phrase(String.raw`happy for (?:you|u|ya|both of you|you both|you guys)`)],
    effect: 'sunshine',
    glyph: 'sunny',
    durationMs: 3200,
    label: 'Happy',
  },
  {
    id: 'GLAD',
    category: 'joy',
    triggers: [phrase(String.raw`glad`), phrase(String.raw`glad (?:to hear|you liked it|you're here|you made it)`)],
    effect: 'warmGlow',
    glyph: 'sunny',
    durationMs: 3200,
    label: 'Glad',
  },
  {
    id: 'BLESSED',
    category: 'joy',
    triggers: [phrase(String.raw`blessed`)],
    effect: 'haloSparkle',
    glyph: 'sparkles',
    durationMs: 3300,
    label: 'Blessed',
  },
  {
    id: 'THRILLED',
    category: 'excitement',
    triggers: [phrase(String.raw`thrilled`)],
    effect: 'sparkleBurst',
    glyph: 'sparkles',
    durationMs: 3300,
    label: 'Thrilled',
  },
  {
    id: 'HYPED',
    category: 'excitement',
    triggers: [phrase(String.raw`hyped`), phrase(String.raw`hyped (?:for|about) (?:this|that|it|tomorrow|tonight|the fest|the event)`)],
    effect: 'bouncingEnergy',
    glyph: 'flash',
    durationMs: 3200,
    label: 'Hyped',
  },
  {
    id: 'PUMPED',
    category: 'excitement',
    triggers: [phrase(String.raw`pumped`), phrase(String.raw`pumped (?:for|about) (?:this|that|it|tomorrow|tonight)`)],
    effect: 'pulseRings',
    glyph: 'pulse',
    durationMs: 3100,
    label: 'Pumped',
  },
  {
    id: 'STOKED',
    category: 'excitement',
    triggers: [phrase(String.raw`stoked`)],
    effect: 'upwardBurst',
    glyph: 'flash',
    durationMs: 3100,
    label: 'Stoked',
  },
  {
    id: 'AWESOME',
    category: 'excitement',
    triggers: [phrase(String.raw`awe?some+`)],
    effect: 'starburst',
    glyph: 'star',
    durationMs: 3200,
    label: 'Awesome',
  },
  {
    id: 'AMAZING',
    category: 'excitement',
    triggers: [phrase(String.raw`amazing`)],
    effect: 'starExpansion',
    glyph: 'star',
    durationMs: 3300,
    label: 'Amazing',
  },
  {
    id: 'VIBING',
    category: 'excitement',
    triggers: [phrase(String.raw`vibin[g']?`)],
    effect: 'wave',
    glyph: 'pulse',
    durationMs: 3200,
    label: 'Vibing',
  },
  {
    id: 'WHOLESOME',
    category: 'warmth',
    triggers: [phrase(String.raw`wholesome`)],
    effect: 'heartCluster',
    glyph: 'heart',
    durationMs: 3300,
    label: 'Wholesome',
  },
  {
    id: 'SWEET',
    category: 'warmth',
    triggers: [phrase(String.raw`swee+t`)],
    effect: 'heartSparkles',
    glyph: 'heart',
    durationMs: 3100,
    label: 'Sweet',
  },
  {
    id: 'WONDERFUL',
    category: 'warmth',
    triggers: [phrase(String.raw`wonderful`)],
    effect: 'haloBurst',
    glyph: 'radio-button-on',
    durationMs: 3300,
    label: 'Wonderful',
  },
  {
    id: 'LOVELY',
    category: 'warmth',
    triggers: [phrase(String.raw`lovely`)],
    effect: 'petalSparkle',
    glyph: 'sparkles',
    durationMs: 3300,
    label: 'Lovely',
  },
  {
    id: 'NICE',
    category: 'approval',
    triggers: [phrase(String.raw`nice+`), phrase(String.raw`nice one`)],
    effect: 'checkBurst',
    glyph: 'checkmark',
    durationMs: 3000,
    label: 'Nice',
  },
];

export const REACTIONS_BY_ID: Record<ReactionId, ReactionDef> = Object.fromEntries(REACTIONS.map((r) => [r.id, r])) as Record<
  ReactionId,
  ReactionDef
>;

/** Messages longer than this are conversation, not an expression. */
const MAX_WORDS = 8;
const NEGATION = /\b(?:not|no|never|don'?t|doesn'?t|didn'?t|isn'?t|wasn'?t|aren'?t|won'?t|can'?t|hardly|barely|stop|without)\b/;

/** Lowercase, keep letters, digits, spaces and apostrophes, collapse whitespace. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9'\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split a message into short clauses so "Yay! We did it!" is judged clause by clause. */
function clauses(text: string): string[] {
  return text
    .split(/[.!?\n,;]+|\s+-\s+/)
    .map(normalise)
    .filter(Boolean);
}

export interface ReactionMatch {
  reaction: ReactionDef;
  /** 0–1: share of the message the expression accounts for. */
  confidence: number;
}

/** Minimum confidence for a moment to play. */
export const CONFIDENCE_THRESHOLD = 0.6;

/**
 * The single dominant reaction a message earns, or null.
 * Deterministic: the same text always gives the same answer on every device.
 */
export function detectReaction(text: string | null | undefined): ReactionMatch | null {
  if (!text) return null;
  const whole = normalise(text);
  if (!whole) return null;
  const totalWords = whole.split(' ').length;
  if (totalWords > MAX_WORDS) return null;
  if (NEGATION.test(whole)) return null;

  const exclaimed = text.includes('!');
  let best: ReactionMatch | null = null;
  for (const clause of clauses(text)) {
    const words = clause.split(' ').length;
    const confidence = words / totalWords;
    if (confidence < CONFIDENCE_THRESHOLD && totalWords > 3) continue;
    for (const reaction of REACTIONS) {
      if (!reaction.triggers.some((re) => re.test(clause))) continue;
      if (!exclaimed && reaction.needsExclamation?.some((re) => re.test(clause))) continue;
      const better =
        !best ||
        CATEGORY_RANK[reaction.category] < CATEGORY_RANK[best.reaction.category] ||
        (CATEGORY_RANK[reaction.category] === CATEGORY_RANK[best.reaction.category] && confidence > best.confidence);
      if (better) best = { reaction, confidence: Math.min(1, confidence) };
    }
  }
  if (!best) return null;
  // A matched clause in a short message counts as the whole message.
  const confidence = totalWords <= 3 ? 1 : best.confidence;
  return confidence >= CONFIDENCE_THRESHOLD ? { reaction: best.reaction, confidence } : null;
}
