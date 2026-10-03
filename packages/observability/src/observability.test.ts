import { describe, expect, it } from 'vitest';
import { createErrorReporter, parseDsn } from './error-reporter';
import { parseTraceparent } from './trace';

describe('error reporter', () => {
  it('is a no-op without a DSN, and with an invalid one', () => {
    expect(createErrorReporter({ service: 'api', environment: 'test' }).enabled).toBe(false);
    const failures: string[] = [];
    const bad = createErrorReporter({ dsn: 'not a dsn', service: 'api', environment: 'test', onFailure: (r) => failures.push(r) });
    expect(bad.enabled).toBe(false);
    expect(failures.join(' ')).toMatch(/not a valid DSN/);
    bad.capture(new Error('ignored'));
  });

  it('parses a DSN into its ingestion endpoint', () => {
    expect(parseDsn('https://abc123@o1.ingest.example.io/42')).toEqual({ publicKey: 'abc123', endpoint: 'https://o1.ingest.example.io/api/42/envelope/' });
    expect(parseDsn('https://key@errors.example.org/prefix/7')).toEqual({ publicKey: 'key', endpoint: 'https://errors.example.org/prefix/api/7/envelope/' });
    expect(parseDsn('https://errors.example.org/7')).toBeNull();
  });

  it('sends the exception with correlation ids, and nothing personal', async () => {
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const reporter = createErrorReporter({
      dsn: 'https://publickey@errors.example.org/7',
      service: 'api',
      environment: 'production',
      release: '1.0.0',
      fetch: (async (url: unknown, init: RequestInit) => {
        sent.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) });
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    expect(reporter.enabled).toBe(true);

    reporter.capture(new TypeError('boom'), {
      requestId: 'req-1',
      traceId: 'a'.repeat(32),
      userId: 'user-9',
      route: '/api/v1/posts/:id',
      method: 'GET',
      // Things a careless caller might pass must not be forwarded.
      body: { password: 'hunter2', content: 'private message text' },
      headers: { cookie: 'real_at=secret' },
    });
    await reporter.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://errors.example.org/api/7/envelope/');
    expect(sent[0]!.headers['X-Sentry-Auth']).toContain('sentry_key=publickey');
    const [, , payload] = sent[0]!.body.trim().split('\n');
    const event = JSON.parse(payload!) as { exception: { values: { type: string; value: string }[] }; tags: Record<string, string>; user: { id: string }; environment: string };
    expect(event.exception.values[0]).toMatchObject({ type: 'TypeError', value: 'boom' });
    expect(event.tags).toMatchObject({ service: 'api', requestId: 'req-1', route: '/api/v1/posts/:id', method: 'GET' });
    expect(event.user).toEqual({ id: 'user-9' });
    expect(event.environment).toBe('production');
    expect(sent[0]!.body).not.toMatch(/hunter2|private message text|real_at/);
  });

  it('does not flood the tracker with a burst of the same error, and survives the tracker being down', async () => {
    let calls = 0;
    const failures: string[] = [];
    const reporter = createErrorReporter({
      dsn: 'https://k@errors.example.org/1',
      service: 'worker',
      environment: 'production',
      onFailure: (reason) => failures.push(reason),
      fetch: (async () => {
        calls += 1;
        throw new Error('connection refused');
      }) as typeof fetch,
    });
    for (let i = 0; i < 25; i += 1) reporter.capture(new Error('same failure'), { kind: 'job' });
    reporter.capture(new Error('a different failure'), { kind: 'job' });
    await reporter.flush();
    expect(calls).toBe(2);
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatch(/unreachable/);
  });
});

describe('trace context', () => {
  it('reads a valid W3C traceparent and rejects anything else', () => {
    expect(parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01')).toEqual({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      parentSpanId: '00f067aa0ba902b7',
    });
    for (const bad of [undefined, '', 'garbage', '00-0000000000000000000000000000000-00f067aa0ba902b7-01', `00-${'0'.repeat(32)}-00f067aa0ba902b7-01`, '00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01']) {
      expect(parseTraceparent(bad)).toBeNull();
    }
  });
});
