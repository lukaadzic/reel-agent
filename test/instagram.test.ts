import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { chatDir, sendText } from '../src/chat.ts';
import { ApiError, split } from '../src/channel.ts';
import type { Fetch } from '../src/channel.ts';
import { connect, readAccount, receive, send, sharedUrl } from '../src/instagram.ts';

const REEL = 'https://www.instagram.com/reel/AAA/';
const at = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+0000');
let chats: object[] = [];
let sent: { url: string; body: { recipient: { id: string }; message: { text: string } } }[] = [];
let answer: () => Response | null = () => null;
let accounts = [{ id: '9', username: 'my.agent' }];

const http: Fetch = async (input, init) => {
  const url = String(input);
  const refused = answer();
  if (refused) return refused;
  if (init?.method === 'POST') {
    sent.push({ url, body: JSON.parse(String(init.body)) as (typeof sent)[number]['body'] });
    return Response.json({ message_id: 'x' });
  }
  if (url.includes('/v27.0/9/conversations')) return Response.json({ data: chats });
  if (url.includes('/me/assigned_instagram_accounts')) return Response.json({ data: accounts });
  throw new Error(`unexpected request: ${url}`);
};
const dm = (id: string, from: string, extra: object, ms = Date.now() + 1000) => ({ id, created_time: at(ms), from: { id: from }, ...extra });
const chat = (id: string, username: string, messages: object[]) => ({
  participants: { data: [{ id: '9', username: 'my.agent' }, { id, username }] }, messages: { data: messages },
});
const inbox = () => {
  const f = path.join(chatDir(), 'in.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { id: string; text: string; shared: string | null }) : [];
};

beforeEach(async () => {
  process.env.REELS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-ig-'));
  chats = [];
  sent = [];
  answer = () => null;
  accounts = [{ id: '9', username: 'my.agent' }];
  await connect('secret-key', '@Robin', http);
});

test('the key is stored privately and a key for the owner account is refused', async () => {
  assert.equal(fs.statSync(path.join(process.env.REELS_HOME!, 'instagram.json')).mode & 0o777, 0o600);
  assert.equal(readAccount()!.owner, 'robin');
  accounts = [{ id: '9', username: 'my.agent' }, { id: '1', username: 'robin' }];
  await assert.rejects(connect('k', 'robin', http), /your own account/);
  accounts = [];
  await assert.rejects(connect('k', 'robin', http), /exactly one/);
  assert.equal(readAccount()!.token, 'secret-key');
});

test('only the owner gets through, once, and never messages from before setup', async () => {
  chats = [
    chat('66', 'stranger', [dm('evil', '66', { message: 'yes' })]),
    chat('1', 'robin', [dm('b', '1', { message: 'hi' }), dm('mine', '9', { message: 'reply' }), dm('old', '1', { message: 'old' }, Date.now() - 60_000), dm('a', '1', { shares: { data: [{ link: REEL }] } })]),
  ];
  await receive(http);
  await receive(http);
  assert.deepEqual(inbox().map((m) => m.id).sort(), ['a', 'b']);
  assert.equal(inbox().find((m) => m.id === 'a')!.shared, REEL);
  assert.equal(readAccount()!.ownerId, '1');
});

test('someone who takes over the owner username later is not the owner', async () => {
  chats = [chat('1', 'robin', [dm('first', '1', { message: 'hi' })])];
  await receive(http);
  chats = [chat('66', 'robin', [dm('evil2', '66', { message: 'yes' })])];
  await receive(http);
  assert.deepEqual(inbox().map((m) => m.id), ['first']);
});

test('long replies are split, sent in order, and a retry does not repeat a part', async () => {
  chats = [chat('1', 'robin', [dm('a', '1', { message: 'hi' })])];
  await receive(http);
  sendText('1', `${'a'.repeat(900)}\n\n${'b'.repeat(900)}`);
  let calls = 0;
  answer = () => (++calls === 2 ? Response.json({ error: { message: 'slow down secret-key', code: 613 } }, { status: 400 }) : null);
  await assert.rejects(send(http), (e: ApiError) => e.retry && !e.message.includes('secret-key'));
  await send(http);
  assert.deepEqual(sent.map((s) => s.body.message.text[0]), ['a', 'b']);
  assert.ok(sent.every((s) => s.body.recipient.id === '1' && s.url.endsWith('/9/messages')));
  assert.deepEqual(fs.readdirSync(path.join(chatDir(), 'out')), []);
});

test('a reply Instagram refuses for good does not block the next one', async () => {
  chats = [chat('1', 'robin', [dm('a', '1', { message: 'hi' })])];
  await receive(http);
  sendText('1', 'late');
  sendText('1', 'next');
  let calls = 0;
  answer = () => (++calls === 1 ? Response.json({ error: { message: 'outside window', code: 10 } }, { status: 400 }) : null);
  await send(http);
  assert.deepEqual(sent.map((s) => s.body.message.text), ['next']);
});

test('split keeps every byte limit and all the words', () => {
  const text = `${'émoji 👍 '.repeat(300)}\n\n${'x'.repeat(2500)}`;
  const parts = split(text, 1000);
  assert.ok(parts.every((p) => Buffer.byteLength(p) <= 1000));
  assert.equal(parts.join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
});

test('sharedUrl prefers a permalink over a media file', () => {
  assert.equal(sharedUrl({ attachments: { data: [{ video_data: { url: 'https://cdn.example.com/v.mp4' }, x: { link: REEL } }] } }), REEL);
  assert.equal(sharedUrl({ message: 'hi' }), null);
});
