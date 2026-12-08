import { CircuitBreaker, Upstream, UpstreamHttpError } from '../src/common/upstream';
import { fakeFetch } from './helpers';

describe('CircuitBreaker', () => {
  it('opens after the threshold, fails fast, then lets one trial through', () => {
    let now = 0;
    const b = new CircuitBreaker(3, 1000, () => now);
    for (let i = 0; i < 3; i++) {
      expect(b.tryAcquire()).toBe(true);
      b.failure();
    }
    expect(b.state).toBe('open');
    expect(b.tryAcquire()).toBe(false);
    now = 1000;
    expect(b.state).toBe('half-open');
    expect(b.tryAcquire()).toBe(true); // the trial
    expect(b.tryAcquire()).toBe(false); // only one at a time
    b.success();
    expect(b.state).toBe('closed');
  });

  it('a failed trial reopens the circuit', () => {
    let now = 0;
    const b = new CircuitBreaker(1, 1000, () => now);
    b.failure();
    now = 1500;
    expect(b.tryAcquire()).toBe(true);
    b.failure();
    expect(b.state).toBe('open');
  });
});

describe('Upstream', () => {
  it('4xx is the caller\'s business: thrown as UpstreamHttpError, breaker untouched', async () => {
    const f = fakeFetch([[/./, 400, { error: 'bad' }]]);
    const u = new Upstream('x', 'http://x', { timeoutMs: 100, breaker: new CircuitBreaker(1), fetchImpl: f.impl });
    await expect(u.get('/a')).rejects.toBeInstanceOf(UpstreamHttpError);
    await expect(u.get('/a')).rejects.toBeInstanceOf(UpstreamHttpError); // still closed
  });

  it('5xx → 502 and counts towards opening; open → 503', async () => {
    const f = fakeFetch([[/./, 500, 'boom']]);
    const u = new Upstream('x', 'http://x', { timeoutMs: 100, breaker: new CircuitBreaker(2, 60_000), fetchImpl: f.impl });
    await expect(u.get('/a')).rejects.toMatchObject({ status: 502, errorCode: 'UPSTREAM_ERROR' });
    await expect(u.get('/a')).rejects.toMatchObject({ status: 502 });
    await expect(u.get('/a')).rejects.toMatchObject({ status: 503, errorCode: 'UPSTREAM_UNAVAILABLE' });
    expect(f.calls).toHaveLength(2); // the third call never left
  });

  it('timeout → 504', async () => {
    const slow = ((_: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const u = new Upstream('x', 'http://x', { timeoutMs: 20, fetchImpl: slow });
    await expect(u.get('/a')).rejects.toMatchObject({ status: 504, errorCode: 'UPSTREAM_TIMEOUT' });
  });

  it('builds query strings without undefined values', async () => {
    const f = fakeFetch([[/./, 200, []]]);
    await new Upstream('x', 'http://x/', { timeoutMs: 100, fetchImpl: f.impl }).get('/search', { q: 'ផ្សារ', a: undefined, n: 2 });
    expect(f.calls[0].url).toBe('http://x/search?q=%E1%9E%95%E1%9F%92%E1%9E%9F%E1%9E%B6%E1%9E%9A&n=2');
  });
});
