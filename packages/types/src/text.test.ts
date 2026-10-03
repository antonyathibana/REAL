import { describe, expect, it } from 'vitest';
import { addPhoneSchema, createPostSchema, decideCaseSchema, onboardingSchema, sendMessageSchema, signupCompleteSchema, signupStartSchema, signupVerifySchema, trackEventsSchema, uploadRequestSchema } from './schemas';
import { extractHashtags, extractMentions, extractUrls, normalizePhone, safeHttpUrl, sanitizeLine, sanitizeText, tokenize } from './text';

describe('extractHashtags', () => {
  it('finds tags, lower-cases them and removes duplicates', () => {
    expect(extractHashtags('Loving #Chai and #chai and #Monsoon2026')).toEqual(['chai', 'monsoon2026']);
  });

  it('supports Indian scripts, including combining marks', () => {
    expect(extractHashtags('सुप्रभात #नमस्ते #हिंदी')).toEqual(['नमस्ते', 'हिंदी']);
    expect(extractHashtags('#தமிழ் #বাংলা')).toEqual(['தமிழ்', 'বাংলা']);
  });

  it('ignores purely numeric tags, tags inside words and URL fragments', () => {
    expect(extractHashtags('issue #123 and mid#word')).toEqual([]);
    expect(extractHashtags('see https://example.org/page#section')).toEqual([]);
  });

  it('respects the maximum', () => {
    expect(extractHashtags('#a1 #b1 #c1 #d1', 2)).toHaveLength(2);
  });
});

describe('extractMentions', () => {
  it('finds usernames and lower-cases them', () => {
    expect(extractMentions('thanks @Asha_Creates and @demo!')).toEqual(['asha_creates', 'demo']);
  });

  it('does not treat email addresses as mentions', () => {
    expect(extractMentions('write to hello@example.org')).toEqual([]);
  });

  it('requires a valid username length', () => {
    expect(extractMentions('@ab is too short')).toEqual([]);
  });
});

describe('tokenize', () => {
  it('splits text into typed tokens that reassemble into the original', () => {
    const text = 'Hi @demo, try #chai at https://example.org/menu today';
    const tokens = tokenize(text);
    expect(tokens.map((t) => t.value).join('')).toBe(text);
    expect(tokens.filter((t) => t.kind !== 'text').map((t) => t.kind)).toEqual(['mention', 'hashtag', 'url']);
  });

  it('does not highlight a hashtag inside a URL', () => {
    const tokens = tokenize('https://example.org/a#frag');
    expect(tokens).toEqual([{ kind: 'url', value: 'https://example.org/a#frag', href: 'https://example.org/a#frag' }]);
  });

  it('only ever produces http(s) link tokens', () => {
    expect(tokenize('javascript:alert(1) data:text/html,x').every((t) => t.kind === 'text')).toBe(true);
  });
});

describe('sanitizing', () => {
  it('removes control characters and bidi overrides, keeps newlines', () => {
    expect(sanitizeText('a\u0000b‮c\r\nd')).toBe('abc\nd');
  });

  it('collapses excessive blank lines and trims', () => {
    expect(sanitizeText('  a\n\n\n\n\n\nb  ')).toBe('a\n\n\nb');
  });

  it('sanitizeLine collapses to a single line', () => {
    expect(sanitizeLine('  Asha \n  Rao ')).toBe('Asha Rao');
  });
});

describe('normalizePhone', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['098765 43210', '+919876543210'],
    ['+91 98765-43210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['+14155550123', '+14155550123'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(['12345', '1234567890', 'not a phone', '+0123'])('rejects %s', (input) => {
    expect(normalizePhone(input)).toBeNull();
  });
});

describe('safeHttpUrl', () => {
  it('accepts http(s) and adds https to bare domains', () => {
    expect(safeHttpUrl('example.org/shop')).toBe('https://example.org/shop');
    expect(safeHttpUrl('http://example.org')).toBe('http://example.org/');
  });

  it('rejects dangerous schemes and non-hosts', () => {
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html,<script>')).toBeNull();
    expect(safeHttpUrl('localhost')).toBeNull();
  });

  it('extractUrls strips trailing punctuation', () => {
    expect(extractUrls('go to https://example.org/a, then https://example.org/b.')).toEqual(['https://example.org/a', 'https://example.org/b']);
  });
});

describe('request schemas', () => {
  const base = { signupToken: 'x'.repeat(43), username: 'asha_r', displayName: 'Asha', password: 'correct-horse-9', acceptTerms: true as const };

  it('sign-up starts from a college email and refuses +tag aliases of the same inbox', () => {
    expect(signupStartSchema.parse({ email: '  Asha@College.AC.in ' }).email).toBe('asha@college.ac.in');
    expect(signupStartSchema.safeParse({ email: 'asha+second@college.ac.in' }).success).toBe(false);
    expect(signupStartSchema.safeParse({ email: 'not-an-email' }).success).toBe(false);
    expect(signupStartSchema.safeParse({}).success).toBe(false);
  });

  it('sign-up bodies cannot carry a college, a role or a verified flag', () => {
    expect(signupStartSchema.safeParse({ email: 'a@college.ac.in', collegeId: '0199a1b2-0000-7000-8000-000000000001' }).success).toBe(false);
    expect(signupVerifySchema.safeParse({ email: 'a@college.ac.in', code: '123456', verified: true }).success).toBe(false);
    expect(signupCompleteSchema.safeParse({ ...base, role: 'COLLEGE_ADMIN' }).success).toBe(false);
    expect(signupCompleteSchema.safeParse({ ...base, collegeId: '0199a1b2-0000-7000-8000-000000000001' }).success).toBe(false);
    expect(signupCompleteSchema.safeParse({ ...base, email: 'someone@else.example' }).success).toBe(false);
    expect(onboardingSchema.safeParse({ departmentId: '0199a1b2-0000-7000-8000-000000000001', courseId: '0199a1b2-0000-7000-8000-000000000002', yearOfStudy: 1, collegeId: '0199a1b2-0000-7000-8000-000000000003' }).success).toBe(false);
    expect(signupCompleteSchema.safeParse(base).success).toBe(true);
  });

  it('a sign-up code is exactly six digits', () => {
    for (const code of ['12345', '1234567', 'abcdef', '12 456', '']) {
      expect(signupVerifySchema.safeParse({ email: 'a@college.ac.in', code }).success, code).toBe(false);
    }
    expect(signupVerifySchema.parse({ email: 'a@college.ac.in', code: ' 012345 ' }).code).toBe('012345');
  });

  it('normalises a mobile number on the way in', () => {
    expect(addPhoneSchema.parse({ phone: '98765 43210' }).phone).toBe('+919876543210');
  });

  it('rejects reserved usernames and unaccepted terms', () => {
    expect(signupCompleteSchema.safeParse({ ...base, username: 'admin' }).success).toBe(false);
    expect(signupCompleteSchema.safeParse({ ...base, acceptTerms: false }).success).toBe(false);
  });

  it('a post needs some content, and a poll cannot carry media', () => {
    expect(createPostSchema.safeParse({ content: '   ' }).success).toBe(false);
    expect(createPostSchema.safeParse({ content: 'hello' }).success).toBe(true);
    const id = '018f3a52-7b1c-7c3d-9e4f-0123456789ab';
    expect(createPostSchema.safeParse({ content: 'q?', mediaIds: [id], poll: { options: ['a', 'b'] } }).success).toBe(false);
    expect(createPostSchema.safeParse({ content: 'q?', poll: { options: ['same', 'Same'] } }).success).toBe(false);
  });

  it('uploads are checked against the allow-list and size limit for their kind', () => {
    const ok = { kind: 'IMAGE', purpose: 'POST', mimeType: 'image/png', sizeBytes: 1024 };
    expect(uploadRequestSchema.safeParse(ok).success).toBe(true);
    expect(uploadRequestSchema.safeParse({ ...ok, mimeType: 'image/svg+xml' }).success).toBe(false);
    expect(uploadRequestSchema.safeParse({ ...ok, sizeBytes: 500 * 1024 * 1024 }).success).toBe(false);
    expect(uploadRequestSchema.safeParse({ ...ok, kind: 'FILE', mimeType: 'application/pdf' }).success).toBe(false);
    expect(uploadRequestSchema.safeParse({ kind: 'FILE', purpose: 'MESSAGE', mimeType: 'application/pdf', sizeBytes: 10 }).success).toBe(true);
  });

  it('a message needs text or an attachment', () => {
    expect(sendMessageSchema.safeParse({ content: '' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ content: 'hi' }).success).toBe(true);
  });

  it('a moderation decision must be internally consistent', () => {
    expect(decideCaseSchema.safeParse({ decision: 'VIOLATION', reason: 'spam', actions: [] }).success).toBe(false);
    expect(decideCaseSchema.safeParse({ decision: 'NO_VIOLATION', reason: 'fine', actions: [{ type: 'WARNING' }] }).success).toBe(false);
    expect(decideCaseSchema.safeParse({ decision: 'VIOLATION', reason: 'spam', actions: [{ type: 'WARNING' }, { type: 'WARNING' }] }).success).toBe(false);
    expect(decideCaseSchema.safeParse({ decision: 'VIOLATION', reason: 'spam', actions: [{ type: 'WARNING' }] }).success).toBe(true);
  });

  it('analytics only accepts allow-listed events and property keys', () => {
    expect(trackEventsSchema.safeParse({ events: [{ name: 'like', properties: { surface: 'feed' } }] }).success).toBe(true);
    expect(trackEventsSchema.safeParse({ events: [{ name: 'like', properties: { email: 'a@example.org' } }] }).success).toBe(false);
    expect(trackEventsSchema.safeParse({ events: [{ name: 'keystroke' }] }).success).toBe(false);
  });
});
