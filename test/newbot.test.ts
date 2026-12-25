import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { Fetch } from '../src/channel.ts';
import { makeBot } from '../src/telegram.ts';
import { POST } from '../site/api/bot.ts';

const KEY = `999:${'k'.repeat(35)}`;
const real = globalThis.fetch;
let queue: { update_id: number; [kind: string]: unknown }[] = [];   // what Telegram kept
let calls: { method: string; body: Record<string, any> }[] = [];
let answer: Record<string, () => Response> = {};

beforeEach(() => {
  process.env.SETUP_BOT_TOKEN = KEY;
  queue = [];
  calls = [];
  answer = {};
  globalThis.fetch = (async (input, init) => {
    const method = String(input).replace(`https://api.telegram.org/bot${KEY}/`, '');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ method, body });
    if (answer[method]) return answer[method]();
    const result: Record<string, unknown> = { getMe: { username: 'MakerBot' }, getUpdates: queue, getManagedBotToken: `${String(body.user_id)}:${'t'.repeat(35)}` };
    return Response.json({ ok: true, result: result[method] ?? true });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = real; });

const add = (update: object) => queue.push({ update_id: queue.length + 1, ...update });
const says = (user: number, text: string, chat = user) => add({ message: { from: { id: user }, chat: { id: chat }, text } });
const creates = (user: number, bot: number) => add({ managed_bot: { user: { id: user }, bot: { id: bot, username: 'any_name_at_all_bot' } } });
const hello = (link: string) => `/start ${new URL(link).searchParams.get('start')}`;
const tokenOf = (bot: number) => `${bot}:${'t'.repeat(35)}`;
const sent = () => calls.filter((c) => c.method === 'sendMessage');

const post = async (body: unknown) => {
  const res = await POST(new Request('https://site.test/api/bot', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as { link?: string; asked?: boolean; token?: string; error?: string }, cache: res.headers.get('cache-control') };
};
const [MINE, THEIRS] = ['a', 'b'].map((c) => ({ secret: c.repeat(64) }));
const site: Fetch = async (input, init) => {
  assert.equal(String(input), 'https://reel-agent.lukaadzic.dev/api/bot');
  return POST(new Request(String(input), init as RequestInit));
};

test('start, the button, create, and the Mac has the bot, whatever it is called', async () => {
  let polls = 0;
  const phone: Fetch = async (input, init) => {
    if (++polls === 6) creates(1, 77);
    return site(input, init);
  };
  let link = '';
  const token = await makeBot((l) => { link = l; says(1, hello(l)); }, 1, phone, 1);
  assert.match(link, /^https:\/\/t\.me\/MakerBot\?start=[\w-]{43}$/);
  assert.equal(token, tokenOf(77));
  assert.equal(sent().length, 1);   // not again on every poll
  assert.equal(sent()[0].body.chat_id, 1);
  assert.match(sent()[0].body.reply_markup.inline_keyboard[0][0].url, /^https:\/\/t\.me\/newbot\/MakerBot\/reel_agent_[0-9a-f]{6}_bot\?name=Reel\+Agent$/);
  assert.deepEqual(calls.find((c) => c.method === 'setManagedBotAccessSettings')?.body, { user_id: 77, is_access_restricted: true });
});

test('a bot only goes to the Mac whose code its owner scanned', async () => {
  const mine = hello((await post(MINE)).body.link!);
  const theirs = hello((await post(THEIRS)).body.link!);
  creates(1, 70);        // made before the hello, so not for this
  says(1, mine);
  says(2, theirs);
  creates(2, 72);
  assert.deepEqual((await post(MINE)).body, { asked: true });
  assert.equal((await post(THEIRS)).body.token, tokenOf(72));
  says(3, mine);         // someone who saw the code on the screen
  creates(3, 73);
  says(1, mine);         // tapped Start twice
  creates(1, 71);
  const claimed = await post(MINE);
  assert.equal(claimed.body.token, tokenOf(71));
  assert.equal(claimed.cache, 'no-store');
});

test('after scanning another code, the next bot is for that one', async () => {
  const mine = hello((await post(MINE)).body.link!);
  const theirs = hello((await post(THEIRS)).body.link!);
  says(1, mine);
  says(1, theirs);
  creates(1, 71);
  assert.equal((await post(MINE)).body.token, undefined);
  assert.equal((await post(THEIRS)).body.token, tokenOf(71));
});

test('a hello in a group does nothing', async () => {
  says(1, hello((await post(MINE)).body.link!), -5);
  assert.ok((await post(MINE)).body.link);
  assert.equal(sent().length, 0);
});

test('anything but a secret is turned away before Telegram hears of it', async () => {
  for (const body of ['', '{', 'null', {}, { secret: 5 }, { secret: 'a'.repeat(63) }, { secret: `${'a'.repeat(63)}\n` }, { secret: ['a'.repeat(64)] }]) assert.equal((await post(body)).status, 400);
  assert.equal(calls.length, 0);
});

test('two Macs asking at once is no error, and when Telegram is down nothing about the key gets out', async (t) => {
  answer.getUpdates = () => Response.json({ ok: false, description: 'Conflict' }, { status: 409 });
  assert.ok((await post(MINE)).body.link);
  const log = t.mock.method(console, 'error', () => {});
  answer.getUpdates = () => { throw new Error(`could not reach https://api.telegram.org/bot${KEY}/getUpdates`); };
  const res = await post(MINE);
  assert.equal(res.status, 502);
  assert.ok(!JSON.stringify([res, log.mock.calls.map((c) => c.arguments)]).includes('kkk'));
});

test('setup rides out a hiccup, gives up in the end, and opens only Telegram links', async () => {
  let n = 0;
  const flaky: Fetch = async (input, init) => (++n === 2 ? new Response('no', { status: 502 }) : site(input, init));
  assert.equal(await makeBot((l) => { says(1, hello(l)); creates(1, 5); }, 1, flaky, 1), tokenOf(5));
  await assert.rejects(makeBot(() => {}, 0.0005, site, 1), /no new bot/);
  await assert.rejects(makeBot(() => assert.fail('shown'), 1, async () => Response.json({ link: `https://evil.test/MakerBot?start=${'a'.repeat(43)}` }), 1), /something else/);
  await assert.rejects(makeBot(() => assert.fail('shown'), 1, async () => new Response('', { status: 404 }), 1), /answered 404/);
});
