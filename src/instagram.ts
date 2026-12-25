// The agent's own Instagram account, through Meta's official API. It polls for typed messages; shared reels come in through webhook.ts.
// Only DMs from the one owner account are ever read into in.jsonl; replies are the files in out/.
import fs from 'node:fs';
import path from 'node:path';
import { ApiError, deliver, loop, writeIn } from './channel.ts';
import type { Fetch, Json } from './channel.ts';
import { home } from './store.ts';
import { isTelegram } from './telegram.ts';

const API = 'https://graph.facebook.com/v27.0';
// What Instagram takes in one message.
const MAX_BYTES = 1000;

interface Account {
  token: string;
  id: string;               // the agent account's Instagram id; every request names it
  username: string;
  owner: string;            // the only username the agent listens to
  ownerId: string | null;   // Instagram's id for the owner in this chat, known after the first DM
  since: number;            // messages older than this were handled or predate the setup
}

const accountPath = () => path.join(home(), 'instagram.json');

export function readAccount(): Account | null {
  try {
    return JSON.parse(fs.readFileSync(accountPath(), 'utf8')) as Account;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function writeAccount(a: Account): void {
  const tmp = `${accountPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(a, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, accountPath());
}

export async function call(token: string, route: string, params: Record<string, string>, body: object | null, http: Fetch): Promise<Json> {
  const url = new URL(`${API}${route}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await http(url, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new ApiError(`Instagram is unreachable: ${err instanceof Error ? err.message : String(err)}`, true);
  }
  const json = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok) {
    const e = (json.error ?? {}) as { message?: string; code?: number; is_transient?: boolean };
    // 4, 17, 32 and 613 are Meta's rate limits.
    const retry = res.status >= 500 || res.status === 429 || e.is_transient === true || [4, 17, 32, 613].includes(e.code ?? 0);
    throw new ApiError(`Instagram said ${res.status}: ${String(e.message ?? 'no detail').replaceAll(token, '[token]').slice(0, 200)}`, retry);
  }
  return json;
}

export async function connect(token: string, owner: string, http: Fetch = fetch): Promise<string> {
  const name = owner.replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9._]{1,30}$/.test(name)) throw new Error('give your own Instagram username, the one you will send reels from');
  const accounts = list(await call(token, '/me/assigned_instagram_accounts', { fields: 'id,username' }, null, http));
  if (accounts.some((x) => String(x.username).toLowerCase() === name)) throw new Error('that key opens your own account; make one that shares only the agent account');
  if (accounts.length !== 1) throw new Error(`that key must open exactly one Instagram account, but it opens ${accounts.length}`);
  const username = String(accounts[0]!.username);
  writeAccount({ token, id: String(accounts[0]!.id), username, owner: name, ownerId: null, since: Date.now() });
  return username;
}

const list = (v: unknown): Json[] => {
  const data = (v as { data?: unknown } | undefined)?.data;
  return Array.isArray(data) ? (data as Json[]) : [];
};

const MESSAGE_FIELDS = 'id,created_time,from,message,attachments,shares';

// The newest messages from the owner, oldest first. Everyone else's DMs are dropped here, unread.
export async function ownerMessages(a: Account, http: Fetch = fetch): Promise<{ ownerId: string | null; messages: Json[] }> {
  const params: Record<string, string> = { platform: 'instagram', fields: `participants,messages.limit(20){${MESSAGE_FIELDS}}` };
  if (a.ownerId) params.user_id = a.ownerId;
  const chats = list(await call(a.token, `/${a.id}/conversations`, params, null, http));
  for (const chat of chats) {
    const owner = list(chat.participants).find((p) => (a.ownerId ? p.id === a.ownerId : String(p.username).toLowerCase() === a.owner));
    if (!owner) continue;
    const messages = list(chat.messages)
      .filter((m) => (m.from as Json | undefined)?.id === owner.id)
      .sort((x, y) => Date.parse(String(x.created_time)) - Date.parse(String(y.created_time)));
    return { ownerId: String(owner.id), messages };
  }
  return { ownerId: a.ownerId, messages: [] };
}

// What someone else wrote, for guide.ts. It never goes to in.jsonl, which is only for you.
export interface Dm { id: string; at: number; from: 'them' | 'me'; text: string; links: { label: string; url: string }[]; buttons: string[] }

const httpsLink = (s: unknown): s is string => typeof s === 'string' && URL.canParse(s) && new URL(s).protocol === 'https:';
const BARE_LINK = /(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}\/[^\s"'<>]+/gi;

export function toDm(m: Json, theirId: string): Dm {
  const cards = list(m.attachments).map((x) => (x.generic_template ?? {}) as Json);
  const pressable = cards.flatMap((c) => (Array.isArray(c.cta) ? (c.cta as Json[]) : []));
  const text = [m.message, ...cards.flatMap((c) => [c.title, c.subtitle])].filter((s): s is string => typeof s === 'string' && !!s).join('\n').slice(0, 5000);
  const written = (text.match(BARE_LINK) ?? []).map((u) => u.replace(/^http:\/\/|^(?!https:)/i, 'https://').replace(/[.,;:!?)\]]+$/, ''));
  return {
    id: String(m.id), at: Date.parse(String(m.created_time)), from: (m.from as Json | undefined)?.id === theirId ? 'them' : 'me', text,
    links: [...pressable.filter((b) => httpsLink(b.url)).map((b) => ({ label: String(b.title ?? '').slice(0, 80), url: String(b.url) })), ...written.filter(httpsLink).map((url) => ({ label: 'in the text', url }))],
    buttons: pressable.filter((b) => b.type === 'postback' && typeof b.title === 'string').map((b) => String(b.title)),
  };
}

// The chat with one person, by the exact username Instagram reports, oldest message first. Message requests are in here too,
// and answering one is what accepts it. Anyone else who writes to the agent stays unread.
export async function chatWith(username: string, userId: string | null, http: Fetch = fetch): Promise<{ userId: string; dms: Dm[] } | null> {
  const a = readAccount();
  if (!a) return null;
  const params: Record<string, string> = { platform: 'instagram', fields: `participants,messages.limit(20){${MESSAGE_FIELDS}}` };
  if (userId) params.user_id = userId;
  for (const chat of list(await call(a.token, `/${a.id}/conversations`, params, null, http))) {
    const them = list(chat.participants).find((p) => String(p.username).toLowerCase() === username);
    if (!them || them.id === a.ownerId || them.id === a.id) continue;
    const id = String(them.id);
    return { userId: id, dms: list(chat.messages).map((m) => toDm(m, id)).sort((x, y) => x.at - y.at) };
  }
  return null;
}

export async function follows(userId: string, http: Fetch = fetch): Promise<boolean> {
  const a = readAccount();
  return !!a && (await call(a.token, `/${userId}`, { fields: 'is_business_follow_user' }, null, http)).is_business_follow_user === true;
}

export async function sendTo(userId: string, text: string, http: Fetch = fetch): Promise<void> {
  const a = readAccount();
  if (a) await call(a.token, `/${a.id}/messages`, {}, { recipient: { id: userId }, message: { text } }, http);
}

const queued = new Set<string>();

export async function receive(http: Fetch = fetch): Promise<void> {
  const a = readAccount();
  if (!a) return;
  const { ownerId, messages } = await ownerMessages(a, http);
  // created_time has whole seconds, so compare by second and let the ids sort out repeats.
  const fresh = messages.filter((m) => Date.parse(String(m.created_time)) >= Math.floor(a.since / 1000) * 1000 && !queued.has(String(m.id)));
  if (!fresh.length && ownerId === a.ownerId) return;
  let since = a.since;
  for (const m of fresh) {
    const ts = Date.parse(String(m.created_time));
    const line = { id: String(m.id), chat: ownerId, ts, text: typeof m.message === 'string' ? m.message : '', shared: sharedUrl(m) };
    writeIn(line);
    queued.add(line.id);
    since = Math.max(since, ts);
  }
  writeAccount({ ...a, ownerId, since });
}

// A shared reel carries a link, either in shares or somewhere inside attachments.
export function sharedUrl(m: Json): string | null {
  const found: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string' && /^https:\/\//.test(v)) found.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(m.shares);
  walk(m.attachments);
  return found.find((u) => /^https:\/\/(www\.)?instagram\.com\//.test(u)) ?? found[0] ?? null;
}

export async function send(http: Fetch = fetch): Promise<void> {
  const a = readAccount();
  if (!a?.ownerId) return;
  await deliver((chat) => !isTelegram(chat), MAX_BYTES, (text, photo) =>
    // Instagram only takes pictures from a public address, and yours stay on your Mac.
    call(a.token, `/${a.id}/messages`, {}, { recipient: { id: a.ownerId }, message: { text: photo ? `${text}\n${photo}` : text } }, http));
}

// Sending looks at a local folder, so it can check far more often than Meta's rate limit lets receiving do.
export const runInstagram = () => Promise.all([loop(receive, 4000), loop(send, 250)]);
