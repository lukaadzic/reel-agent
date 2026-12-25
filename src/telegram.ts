// The quick way to reach the agent: a Telegram bot of your own. It needs no public address, because the Mac asks Telegram
// for news and Telegram holds the answer until there is some. Only private messages from the one paired account are read.
import { randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ApiError, deliver, loop, writeIn } from './channel.ts';
import type { Fetch, Json } from './channel.ts';
import { COMMANDS } from './chat.ts';
import { home } from './store.ts';

// Telegram counts 4096 characters, and a character is never less than one byte.
const MAX_BYTES = 4096;
const POLL_SEC = 50;
const TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,64}$/;
const PREFIX = 'tg:';
const MAKER = 'https://reel-agent.lukaadzic.dev/api/bot';   // site/api/bot.ts
const HELLO = /^https:\/\/t\.me\/\w{5,32}\?start=[\w-]{43}$/;

interface Bot {
  token: string;
  username: string;
  ownerId: number;   // Telegram's number for your account. A username can change hands, this cannot.
  offset: number;    // the next update to ask for; asking for it tells Telegram the ones before it arrived
}

export const botPath = () => path.join(home(), 'telegram.json');

export function readBot(): Bot | null {
  try {
    return JSON.parse(fs.readFileSync(botPath(), 'utf8')) as Bot;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function writeBot(b: Bot): void {
  fs.mkdirSync(home(), { recursive: true });
  const tmp = `${botPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(b, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, botPath());
}

async function ask(token: string, method: string, body: object | FormData, http: Fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await http(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', ...(body instanceof FormData ? { body } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      redirect: 'error', signal: AbortSignal.timeout((POLL_SEC + 15) * 1000),
    });
  } catch {
    // Not the error itself: the token is part of the address.
    throw new ApiError('Telegram is unreachable', true, 5000);
  }
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; description?: string; parameters?: { retry_after?: number } };
  if (res.ok && json.ok === true) return json.result;
  // 409: something else is asking with the same token, for example setup while the agent runs.
  const retry = res.status >= 500 || res.status === 429 || res.status === 409;
  const after = json.parameters?.retry_after;
  throw new ApiError(`Telegram said ${res.status}: ${String(json.description ?? 'no detail').replaceAll(token, '[token]').slice(0, 200)}`, retry, typeof after === 'number' ? after * 1000 : retry ? 5000 : 60_000);
}

interface Update { update_id: number; message?: { from?: { id?: number }; chat?: { type?: string }; date?: number; text?: string; caption?: string; forward_origin?: Json } }
const updates = async (token: string, offset: number, timeout: number, http: Fetch) =>
  (await ask(token, 'getUpdates', { offset, timeout, allowed_updates: ['message'] }, http)) as Update[];

export async function checkToken(token: string, http: Fetch = fetch): Promise<string> {
  if (!TOKEN.test(token)) throw new Error('that is not a bot token, it looks like 110201543:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw');
  return String((await ask(token, 'getMe', {}, http) as { username?: string }).username);
}

// A bot of your own without @BotFather: you say hello to the setup bot, it offers to make one, and the site hands over its
// token. The secret never leaves this process except to claim the bot, so nobody else can.
export async function makeBot(show: (link: string) => unknown, minutes = 10, http: Fetch = fetch, everyMs = 3000): Promise<string> {
  const secret = randomBytes(32).toString('hex');
  let asked = false;   // whether the setup bot has written to you, so it does that once
  const step = async () => {
    const res = await http(MAKER, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret, asked }), redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`the site answered ${res.status}`);
    return (await res.json()) as { link?: unknown; asked?: unknown; token?: unknown };
  };
  const { link } = await step();
  if (typeof link !== 'string' || !HELLO.test(link)) throw new Error('the site sent something else than a link');
  await show(link);
  for (const until = Date.now() + minutes * 60_000; Date.now() < until;) {
    await new Promise((r) => setTimeout(r, everyMs));
    const news = await step().catch(() => null);   // a hiccup, ask again
    if (typeof news?.token === 'string') return news.token;
    asked ||= news?.asked === true;
  }
  throw new Error('no new bot showed up');
}

// Everything on the bot's profile that would otherwise be typed into @BotFather. The name stays what you called it.
// Returns what Telegram refused, because a bot without a picture still works.
export async function dress(token: string, http: Fetch = fetch): Promise<string[]> {
  const photo = new FormData();
  photo.set('photo', JSON.stringify({ type: 'static', photo: 'attach://icon' }));
  photo.set('icon', new Blob([fs.readFileSync(path.join(import.meta.dirname, '..', 'assets', 'bot.jpg'))], { type: 'image/jpeg' }), 'icon.jpg');
  const parts: [string, string, object][] = [
    ['description', 'setMyDescription', { description: "Share a reel, a TikTok or a YouTube Short to this chat. I watch it, check it against what you already have, and text you a plan. Nothing happens on your Mac until you say yes.\n\nYou can also text me something to get done on your Mac.\n\nI only answer the person who set me up." }],
    ['about text', 'setMyShortDescription', { short_description: 'Share a reel, get a plan, say yes. I only answer my owner. Get your own at reel-agent.lukaadzic.dev' }],
    ['menu', 'setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })) }],
    ['picture', 'setMyProfilePhoto', photo],
  ];
  const refused: string[] = [];
  for (const [what, method, body] of parts) {
    await ask(token, method, body, http).catch((err: unknown) => refused.push(`${what} (${err instanceof Error ? err.message : 'unknown'})`));
  }
  return refused;
}

// Opening this and tapping Start sends the code by itself.
export const startLink = (username: string, code: string): string => `https://t.me/${username}?start=${code}`;

export const newCode = (): string => String(randomInt(1_000_000)).padStart(6, '0');

// Whoever sends the code from the terminal is the owner, for good. A few wrong ones end it, so it cannot be guessed.
export async function pair(token: string, username: string, code: string, minutes = 10, http: Fetch = fetch): Promise<void> {
  const until = Date.now() + minutes * 60_000;
  let offset = 0;
  let wrong = 0;
  while (Date.now() < until) {
    let news: Update[];
    try {
      news = await updates(token, offset, 10, http);
    } catch (err) {
      if (!(err instanceof ApiError && err.retry)) throw err;
      await new Promise((r) => setTimeout(r, Math.min(err.waitMs, 5000)));
      continue;
    }
    for (const u of news) {
      offset = u.update_id + 1;
      const { from, chat, text = '' } = u.message ?? {};
      const said = /^\s*(?:\/start\s+)?(\d{6})\s*$/.exec(text)?.[1];
      if (chat?.type !== 'private' || typeof from?.id !== 'number' || !said) continue;
      if (said === code) return writeBot({ token, username, ownerId: from.id, offset });
      if (++wrong === 5) throw new Error('five wrong codes, so I stopped. Run it again for a new one');
    }
  }
  throw new Error('the code never arrived');
}

export async function receive(http: Fetch = fetch): Promise<void> {
  const bot = readBot();
  if (!bot) return;
  const news = await updates(bot.token, bot.offset, POLL_SEC, http);
  for (const { update_id: id, message: m } of news) {
    if (!m || m.from?.id !== bot.ownerId || m.chat?.type !== 'private') continue;
    const text = m.text ?? m.caption ?? '';
    // Forwarded words are someone else's, so they never count as yours. Only a link in them is of use.
    const own = m.forward_origin ? (text.match(/https:\/\/\S+/)?.[0] ?? '') : text;
    writeIn({ id: `${PREFIX}${id}`, chat: `${PREFIX}${bot.ownerId}`, ts: (m.date ?? 0) * 1000, text: own, shared: null, ...(own ? {} : { unreadable: true }) });
  }
  const last = news.at(-1);
  // Read again: setup may have paired another bot while this was waiting.
  if (last && readBot()?.token === bot.token) writeBot({ ...bot, offset: last.update_id + 1 });
}

export async function send(http: Fetch = fetch): Promise<void> {
  const bot = readBot();
  if (!bot) return;
  await deliver((chat) => chat === `${PREFIX}${bot.ownerId}`, MAX_BYTES, (text, photo) => {
    if (!photo) return ask(bot.token, 'sendMessage', { chat_id: bot.ownerId, text, link_preview_options: { is_disabled: true } }, http);
    const form = new FormData();
    form.set('chat_id', String(bot.ownerId));
    form.set('caption', text.slice(0, 1000));
    form.set('photo', new Blob([fs.readFileSync(photo)], { type: 'image/png' }), 'picture.png');
    return ask(bot.token, 'sendPhoto', form, http);
  });
}

export const isTelegram = (chat: string): boolean => chat.startsWith(PREFIX);
export const ownerChat = (): string => `${PREFIX}${readBot()!.ownerId}`;
export const runTelegram = () => Promise.all([loop(() => receive(), 1000), loop(() => send(), 250)]);
