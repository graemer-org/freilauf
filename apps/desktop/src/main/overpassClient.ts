/**
 * The app's one outgoing HTTP request (docs/adr/0011-osm-scenery.md): an Overpass query for a
 * route's scenery, sent from the main process so the renderer's CSP stays closed and the
 * request carries a generic User-Agent naming the app (nothing about the rider). Only asks the
 * servers the settings lead to; the renderer picks one by its number, never by an address, and
 * one request at a time is its job (sceneryService).
 * The fetch implementation is injected (Electron's net.fetch in the app; a fake in tests).
 */
import { OVERPASS_USER_AGENT, overpassBody, serverHost } from '@freilauf/routes';
import type { OverpassReply } from '../shared/contract';
import { isOverpassUrl } from './settings';

/** The subset of fetch used here. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  body?: ReadableStream<Uint8Array> | null;
}>;

/** Longest answer accepted (bytes); a corridor query is far below that. */
export const MAX_OVERPASS_BYTES = 64 * 1024 * 1024;
/** Client-side limit per request: the server's own limit (60 s) plus queueing and transfer. */
export const OVERPASS_CLIENT_TIMEOUT_MS = 120_000;
/** Longest query text accepted from the renderer. */
export const MAX_QUERY_CHARS = 20_000;

/** Retry-After in seconds (a number or an HTTP date), or null. */
export function retryAfterSeconds(v: string | null, now = Date.now()): number | null {
  if (!v) return null;
  const n = Number(v.trim());
  if (Number.isFinite(n) && n >= 0) return Math.min(3600, n);
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, Math.min(3600, (t - now) / 1000)) : null;
}

/** Reads an answer body, refusing more than `limit` bytes. */
export async function readLimited(
  res: { text(): Promise<string>; body?: ReadableStream<Uint8Array> | null },
  limit: number,
): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (text.length > limit) throw new Error('answer too large');
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error('answer too large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export class OverpassClient {
  readonly #fetch: FetchLike;
  readonly #servers: () => readonly string[];
  readonly #log: (m: string) => void;
  readonly #timeoutMs: number;
  readonly #inFlight = new Map<string, AbortController>();

  constructor(options: {
    fetch: FetchLike;
    /** First choice first (`overpassServers`). */
    servers: () => readonly string[];
    log?: (m: string) => void;
    timeoutMs?: number;
  }) {
    this.#fetch = options.fetch;
    this.#servers = options.servers;
    this.#log = options.log ?? (() => undefined);
    this.#timeoutMs = options.timeoutMs ?? OVERPASS_CLIENT_TIMEOUT_MS;
  }

  get inFlight(): number {
    return this.#inFlight.size;
  }

  #url(server: number): string {
    const url = this.#servers()[server];
    if (!isOverpassUrl(url)) throw new Error('No valid map server address is set.');
    return url;
  }

  query(requestId: string, query: string, server = 0): Promise<OverpassReply> {
    if (typeof query !== 'string' || query.length === 0 || query.length > MAX_QUERY_CHARS)
      return Promise.reject(new Error('invalid query'));
    return this.#send(
      requestId,
      () => this.#url(server),
      {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'application/json',
      },
      overpassBody(query),
    );
  }

  /** The server's status page: when this computer may ask again. */
  async status(requestId: string, server = 0): Promise<string> {
    const url = (): string => this.#url(server).replace(/\/interpreter\/?$/, '/status');
    const reply = await this.#send(requestId, url, { Accept: 'text/plain' });
    return reply.status === 200 ? reply.text.slice(0, 10_000) : '';
  }

  async #send(
    requestId: string,
    address: () => string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<OverpassReply> {
    const url = address();
    const what = body === undefined ? 'status' : 'query';
    this.#inFlight.get(requestId)?.abort();
    const ctl = new AbortController();
    this.#inFlight.set(requestId, ctl);
    const timer = setTimeout(() => ctl.abort(new Error('timed out')), this.#timeoutMs);
    const started = Date.now();
    try {
      const res = await this.#fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'User-Agent': OVERPASS_USER_AGENT, ...headers },
        ...(body === undefined ? {} : { body }),
        signal: ctl.signal,
      });
      const text = await readLimited(res, MAX_OVERPASS_BYTES);
      this.#log(
        `overpass ${what} (${serverHost(url)}) ${res.status} in ${Date.now() - started} ms, ${Math.round(text.length / 1024)} KB`,
      );
      return {
        status: res.status,
        text,
        retryAfterS: retryAfterSeconds(res.headers.get('retry-after')),
      };
    } catch (e) {
      const reason = ctl.signal.aborted
        ? ctl.signal.reason instanceof Error
          ? ctl.signal.reason.message
          : 'cancelled'
        : e instanceof Error
          ? e.message
          : String(e);
      this.#log(`overpass request failed: ${reason}`);
      throw new Error(reason);
    } finally {
      clearTimeout(timer);
      if (this.#inFlight.get(requestId) === ctl) this.#inFlight.delete(requestId);
    }
  }

  cancel(requestId: string): void {
    const ctl = this.#inFlight.get(requestId);
    if (!ctl) return;
    ctl.abort(new Error('cancelled'));
    this.#inFlight.delete(requestId);
  }

  cancelAll(): void {
    for (const id of [...this.#inFlight.keys()]) this.cancel(id);
  }
}
