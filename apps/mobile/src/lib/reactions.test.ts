import { describe, expect, it } from 'vitest';
import { REACTIONS, detectReaction, type ReactionId } from './reactions';

const id = (text: string) => detectReaction(text)?.reaction.id ?? null;

/** Every trigger example from the REAL emotional message brief. */
const EXAMPLES: Record<ReactionId, string[]> = {
  LOVE_IT: ['Love it', 'I love this', 'I love you', 'Love this', 'Love it so much'],
  AWESOME: ['Awesome!', 'That’s awesome', 'So awesome'],
  YAY: ['Yay!', 'Yayyy', 'Yesss!', 'Yes!'],
  HURRAY: ['Hurray!', 'We did it!', 'Finally!', 'Victory!'],
  WOOHOO: ['Woohoo!', 'Woooo!', 'Let’s go!', 'Woo!'],
  GLAD: ['I’m glad', 'Glad to hear that', 'So glad'],
  HAPPY: ['I’m happy', 'So happy', 'Happy for you'],
  HYPED: ['I’m hyped', 'So hyped', 'Hyped for this'],
  PUMPED: ['I’m pumped', 'Pumped for this', 'So pumped'],
  THRILLED: ['I’m thrilled', 'Absolutely thrilled', 'So thrilled'],
  SWEET: ['That’s sweet', 'So sweet', 'Sweet!'],
  NICE: ['Nice!', 'That’s nice', 'Very nice'],
  LOVELY: ['Lovely', 'That’s lovely', 'Absolutely lovely'],
  WONDERFUL: ['Wonderful!', 'That’s wonderful', 'Absolutely wonderful'],
  AMAZING: ['Amazing!', 'That’s amazing', 'So amazing'],
  VIBING: ['Vibing', 'We’re vibing', 'Just vibing'],
  WHOLESOME: ['Wholesome', 'So wholesome', 'That’s wholesome'],
  STOKED: ['Stoked!', 'So stoked', 'I’m stoked'],
  BESTIE: ['Bestie', 'You’re the bestie', 'Thanks bestie'],
  BLESSED: ['Blessed', 'Feeling blessed', 'So blessed'],
};

describe('emotional message engine', () => {
  it('defines every reaction exactly once', () => {
    expect(REACTIONS.map((r) => r.id).sort()).toEqual(Object.keys(EXAMPLES).sort());
  });

  for (const [reaction, phrases] of Object.entries(EXAMPLES)) {
    it.each(phrases)(`"%s" -> ${reaction}`, (text) => {
      expect(id(text)).toBe(reaction);
    });
  }

  it.each([
    'yes',
    'finally',
    'ok',
    'see you at 5 in the canteen',
    'not awesome at all',
    'I don’t love it',
    'it was not nice',
    'Can you send the notes for the awesome lecture yesterday please',
    'Awesome, see you at the library at five',
    'happy birthday',
    '',
  ])('does not fire for "%s"', (text) => {
    expect(id(text)).toBeNull();
  });

  it('picks one dominant reaction by category: love beats approval', () => {
    expect(id('Love it! Nice!')).toBe('LOVE_IT');
  });

  it('picks celebration over joy in "Yay! We did it!"', () => {
    expect(id('Yay! We did it!')).toBe('HURRAY');
  });

  it('is deterministic, so sender and receiver see the same moment', () => {
    for (const phrases of Object.values(EXAMPLES)) {
      for (const text of phrases) expect(detectReaction(text)?.reaction.id).toBe(detectReaction(text)?.reaction.id);
    }
  });

  it('makes every moment last at least 3 seconds, with "Love it" the longest', () => {
    for (const r of REACTIONS) expect(r.durationMs).toBeGreaterThanOrEqual(3000);
    const love = REACTIONS.find((r) => r.id === 'LOVE_IT')!;
    expect(Math.max(...REACTIONS.map((r) => r.durationMs))).toBe(love.durationMs);
  });

  it('reports full confidence for a short expression', () => {
    expect(detectReaction('So stoked!')?.confidence).toBe(1);
  });
});
