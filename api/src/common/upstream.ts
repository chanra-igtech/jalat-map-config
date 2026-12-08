import { HttpStatus } from '@nestjs/common';

import { AppError, ErrorCode } from './errors';
import { upstreamDuration } from './observability';

/**
 * Minimal circuit breaker. After `threshold` consecutive failures the circuit opens and calls fail
 * fast for `resetMs`; then one trial call is let through (half-open): success closes it, failure
 * opens it again. Only engine failures count (network errors, timeouts, 5xx), never 4xx answers.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  private trialInFlight = false;

  constructor(
    private readonly threshold = 5,
    private readonly resetMs = 10_000,
    private readonly now: () => number = Date.now
  ) {}

  get state(): 'closed' | 'open' | 'half-open' {
    if (this.failures < this.threshold) return 'closed';
    return this.now() - this.openedAt >= this.resetMs ? 'half-open' : 'open';
  }

  /** true if a call may go ahead now. */
  tryAcquire(): boolean {
    const s = this.state;
    if (s === 'closed') return true;
    if (s === 'half-open' && !this.trialInFlight) {
      this.trialInFlight = true;
      return true;
    }
    return false;
  }

  success(): void {
    this.failures = 0;
    this.trialInFlight = false;
  }

  failure(): void {
    this.trialInFlight = false;
    this.failures++;
    if (this.failures >= this.threshold) this.openedAt = this.now();
  }
}

/** A 4xx answer from an engine: the adapter decides what it means for the API client. */
export class UpstreamHttpError extends Error {
  constructor(
    readonly upstream: string,
    readonly status: number,
    readonly body: unknown
  ) {
    super(`${upstream} answered HTTP ${status}`);
  }
}

export interface UpstreamOptions {
  timeoutMs: number;
  breaker?: CircuitBreaker;
  fetchImpl?: typeof fetch;
}

/** JSON HTTP client for one engine, with a timeout, a circuit breaker and latency metrics. */
export class Upstream {
  readonly breaker: CircuitBreaker;
  private readonly fetchImpl: typeof fetch;

  constructor(
    readonly name: string,
    readonly baseUrl: string,
    private readonly opts: UpstreamOptions
  ) {
    this.breaker = opts.breaker ?? new CircuitBreaker();
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get<T>(path: string, query: Record<string, string | number | undefined> = {}, timeoutMs?: number): Promise<T> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) qs.set(k, String(v));
    const s = qs.toString();
    return this.request<T>('GET', s ? `${path}?${s}` : path, undefined, timeoutMs);
  }

  post<T>(path: string, body: unknown, timeoutMs?: number): Promise<T> {
    return this.request<T>('POST', path, body, timeoutMs);
  }

  private async request<T>(method: string, path: string, body: unknown, timeoutMs?: number): Promise<T> {
    if (!this.breaker.tryAcquire()) {
      upstreamDuration.labels(this.name, 'open').observe(0);
      throw new AppError(
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCode.UPSTREAM_UNAVAILABLE,
        `The ${this.name} engine is unavailable; retry shortly`,
        undefined,
        { 'Retry-After': '10' }
      );
    }
    const timer = upstreamDuration.startTimer({ upstream: this.name });
    let res: Response;
    try {
      res = await this.fetchImpl(this.baseUrl.replace(/\/$/, '') + path, {
        method,
        headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs ?? this.opts.timeoutMs)
      });
    } catch (e) {
      this.breaker.failure();
      const timeout = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
      timer({ outcome: timeout ? 'timeout' : 'error' });
      throw timeout
        ? new AppError(HttpStatus.GATEWAY_TIMEOUT, ErrorCode.UPSTREAM_TIMEOUT, `The ${this.name} engine did not answer in time`)
        : new AppError(HttpStatus.BAD_GATEWAY, ErrorCode.UPSTREAM_ERROR, `The ${this.name} engine could not be reached`);
    }

    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* keep text */
    }
    if (res.status >= 500) {
      this.breaker.failure();
      timer({ outcome: 'http_5xx' });
      throw new AppError(HttpStatus.BAD_GATEWAY, ErrorCode.UPSTREAM_ERROR, `The ${this.name} engine failed (HTTP ${res.status})`);
    }
    this.breaker.success();
    if (res.status >= 400) {
      timer({ outcome: 'http_4xx' });
      throw new UpstreamHttpError(this.name, res.status, parsed);
    }
    timer({ outcome: 'ok' });
    return parsed as T;
  }
}
