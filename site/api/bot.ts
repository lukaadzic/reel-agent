// Makes a Telegram bot for someone setting up Reel Agent, so they don't have to deal with @BotFather. Telegram lets a bot
// create bots for people: they say hello to it, tap Create, own the bot, and this hands its token to the Mac that asked.
// The Mac sends a secret and the hello carries its hash, so a bot only goes to the Mac whose code its owner scanned.
// Nothing is stored here. Telegram keeps the last day of hellos and new bots, and that's looked through each time.
import { createHash } from 'node:crypto';

interface Update {
  update_id: number;
  message?: { from?: { id: number }; chat: { id: number }; text?: string };
  managed_bot?: { user: { id: number }; bot: { id: number } };
}

class Busy extends Error {}

async function ask(method: string, body: object = {}): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${process.env.SETUP_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json()) as { ok?: boolean; result?: unknown };
  if (json.ok === true) return json.result;
  throw res.status === 409 ? new Busy(method) : new Error(`${method} got ${res.status}`);
}

const reply = (status: number, body: object) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function POST(req: Request): Promise<Response> {
  const { secret, asked } = (await req.json().catch(() => null) ?? {}) as { secret?: unknown; asked?: unknown };
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret)) return reply(400, { error: 'bad request' });
  const hash = createHash('sha256').update(secret).digest();
  const hello = `/start ${hash.toString('base64url')}`;
  try {
    // Telegram's own queue is the storage, its last 100 entries. A setup needs about 3, so some 30 at the same
    // moment. If it ever gets that busy, this needs a webhook and a real store. Two asking at once is Busy, and the Mac asks again.
    const updates = await ask('getUpdates', { offset: -100, allowed_updates: ['message', 'managed_bot'] }).catch((err: unknown) => {
      if (err instanceof Busy) return [];
      throw err;
    }) as Update[];
    // The first one to scan it, in case someone else saw the code on the screen.
    const start = updates.find((u) => u.message?.text === hello && u.message.from?.id === u.message.chat.id);
    const user = start?.message?.from?.id;
    if (!start || !user) {
      const { username } = await ask('getMe') as { username: string };
      return reply(200, { link: `https://t.me/${username}?start=${hash.toString('base64url')}` });
    }
    // The bot they make next, unless they scanned another Mac's code in between. Then it's for that one.
    const bot = updates.find((u) => u.update_id > start.update_id && (u.managed_bot?.user.id === user
      || (u.message?.from?.id === user && u.message.text !== hello && /^\/start \S/.test(u.message.text ?? ''))))?.managed_bot?.bot;
    if (!bot) {
      if (asked !== true) {
        const { username } = await ask('getMe') as { username: string };
        await ask('sendMessage', {
          chat_id: user,
          text: 'Hi! Tap the button, then Create. Name your bot whatever you like.',
          reply_markup: { inline_keyboard: [[{ text: 'Make my bot', url: `https://t.me/newbot/${username}/reel_agent_${hash.toString('hex', 0, 3)}_bot?name=Reel+Agent` }]] },
        });
      }
      return reply(200, { asked: true });
    }
    // Nobody but its owner can even open the chat. The agent ignores strangers anyway, so it goes on without this.
    await ask('setManagedBotAccessSettings', { user_id: bot.id, is_access_restricted: true }).catch(() => console.error('could not restrict a new bot'));
    return reply(200, { token: await ask('getManagedBotToken', { user_id: bot.id }) });
  } catch (err) {
    // The error can carry the address, and the token is part of it.
    console.error('telegram failed', err instanceof Error ? err.name : 'unknown');
    return reply(502, { error: 'Telegram did not answer' });
  }
}
