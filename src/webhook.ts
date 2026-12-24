// Shared reels. Instagram hides them from the inbox that instagram.ts polls and only pushes them to a web address,
// so this one small server is reachable from the internet, through the tunnel. It takes signed deliveries from Meta
// and nothing else, and of those only shares sent by the owner. Typed messages still come from polling.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { chatDir } from './chat.ts';
import { call, readAccount } from './instagram.ts';
import type { Fetch } from './channel.ts';
import { home } from './store.ts';

export const PORT = 8787;
export const ROUTE = '/instagram';
const PRIVACY = '/privacy';
const MAX_BODY = 1024 * 1024;

export interface Hook { appId: string; appSecret: string; verifyToken: string; callback: string | null }
export const hookPath = () => path.join(home(), 'webhook.json');

export function readHook(): Hook | null {
  try {
    return JSON.parse(fs.readFileSync(hookPath(), 'utf8')) as Hook;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export function writeHook(hook: Hook): void {
  const tmp = `${hookPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(hook), { mode: 0o600 });
  fs.renameSync(tmp, hookPath());
}

// ngrok can come back with a new address after a restart. Ask its local status page for the current one and,
// if Meta still has the old one, tell Meta. Returns null while the tunnel is down.
export async function registerAddress(request: Fetch = fetch): Promise<string | null> {
  const hook = readHook();
  if (!hook) return null;
  const status = await request('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(5000) }).then((r) => r.json(), () => null) as { tunnels?: { public_url: string; config: { addr: string } }[] } | null;
  const found = status?.tunnels?.find((t) => t.public_url.startsWith('https://') && t.config.addr.endsWith(`:${PORT}`));
  if (!found) return null;
  const callback = `${found.public_url}${ROUTE}`;
  if (callback === hook.callback) return callback;
  await call(`${hook.appId}|${hook.appSecret}`, `/${hook.appId}/subscriptions`, {}, { object: 'instagram', callback_url: callback, verify_token: hook.verifyToken, fields: 'messages' }, request);
  writeHook({ ...hook, callback });
  return callback;
}

// After an hour of failed deliveries, so with the laptop closed, Meta drops this and stops pushing reels until asked again.
export async function subscribe(request: Fetch = fetch): Promise<void> {
  const account = readAccount();
  if (account) await call(account.token, `/${account.id}/subscribed_apps`, { subscribed_fields: 'messages' }, {}, request);
}

export async function keepAddress(): Promise<never> {
  let subscribed = 0;
  for (;;) {
    await registerAddress().then(async (address) => {
      // The clock jumps ahead over a sleep, so this also runs right after waking up.
      if (!address || Date.now() - subscribed < 10 * 60_000) return;
      await subscribe();
      subscribed = Date.now();
    }).catch((err) => console.error(`address: ${err instanceof Error ? err.message : String(err)}`));
    await new Promise((r) => setTimeout(r, 30_000));
  }
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

type Json = Record<string, unknown>;
const items = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => !!x && typeof x === 'object') : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

// The owner's shares in one delivery, as lines for in.jsonl.
export function shares(body: unknown, ownerId: string): object[] {
  return items((body as Json | null)?.entry).flatMap((e) => items(e.messaging)).flatMap((event): object[] => {
    const m = (event.message ?? {}) as Json;
    const mid = str(m.mid);
    if ((event.sender as Json | undefined)?.id !== ownerId || !mid || m.is_deleted) return [];
    const line = { id: mid, chat: ownerId, ts: typeof event.timestamp === 'number' ? event.timestamp : Date.now(), text: '' };
    if (!m.text) console.log(`share received: ${items(m.attachments).map((x) => `${x.type} (${Object.keys((x.payload ?? {}) as Json)})`).join(', ') || 'nothing readable'}`);
    const payload = items(m.attachments).map((a) => (a.payload ?? {}) as Json).find((p) => str(p.url));
    if (payload) return [{ ...line, shared: payload.url, caption: str(payload.title) }];
    return m.is_unsupported ? [{ ...line, unreadable: true }] : [];
  });
}

async function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    if ((size += c.length) > MAX_BODY) return null;
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function answer(req: http.IncomingMessage, hook: Hook): Promise<[number, string]> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  // Meta only publishes an app that has one.
  if (url.pathname === PRIVACY && req.method === 'GET') return [200, fs.readFileSync(path.join(import.meta.dirname, '..', 'privacy', 'index.html'), 'utf8')];
  if (url.pathname !== ROUTE) return [404, ''];
  if (req.method === 'GET') {
    const challenge = url.searchParams.get('hub.challenge') ?? '';
    return same(url.searchParams.get('hub.verify_token') ?? '', hook.verifyToken) && /^\d+$/.test(challenge) ? [200, challenge] : [403, ''];
  }
  if (req.method !== 'POST') return [405, ''];
  const body = await readBody(req);
  if (!body) return [413, ''];
  const signed = `sha256=${createHmac('sha256', hook.appSecret).update(body).digest('hex')}`;
  if (!same(String(req.headers['x-hub-signature-256'] ?? ''), signed)) return [403, ''];
  const ownerId = readAccount()?.ownerId;
  // Not knowing the owner yet is temporary: refuse, and Meta delivers it again.
  if (!ownerId) return [503, ''];
  const lines = shares(JSON.parse(body.toString('utf8')), ownerId);
  // Written before the 200, so a delivery Meta thinks we have is never lost. chat.ts drops repeats by id.
  if (lines.length) {
    fs.mkdirSync(chatDir(), { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(chatDir(), 'in.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''), { mode: 0o600 });
  }
  return [200, ''];
}

export function serveHook(hook: Hook, port: number = PORT): http.Server {
  const server = http.createServer((req, res) => {
    answer(req, hook).catch((err): [number, string] => {
      console.error(`webhook: ${err instanceof Error ? err.message : String(err)}`);
      return [500, ''];
    }).then(([status, text]) => res.writeHead(status, { 'content-type': `text/${text.startsWith('<!doctype html>') ? 'html' : 'plain'}; charset=utf-8` }).end(text));
  });
  server.requestTimeout = 15_000;
  // Only this Mac can reach it directly; the tunnel is the one way in from outside.
  return server.listen(port, '127.0.0.1');
}
