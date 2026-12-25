import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanText, findings, inventory, putAway, testRules, undo } from '../src/clean.ts';
import type { CleanDeps } from '../src/clean.ts';
import { Chat, chatDir, readIntent } from '../src/chat.ts';
import type { ChatDeps } from '../src/chat.ts';

const DAY = 24 * 60 * 60_000;
let base = '';
let usage = '';
// Made just now on disk, so the clock is what makes them old.
const LATER = Date.now() + 100 * DAY;
const was = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  process.env.REELS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-clean-'));
  process.env.CLAUDE_CONFIG_DIR = base = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-'));
  usage = path.join(base, 'usage.json');
  for (const s of ['used', 'old', 'never']) fs.mkdirSync(path.join(base, 'skills', s), { recursive: true });
  fs.mkdirSync(path.join(base, 'rules'));
  fs.writeFileSync(path.join(base, 'rules', 'short-commits.md'), 'Keep commits short.');
  fs.writeFileSync(path.join(base, 'rules', 'colors.md'), 'Three colours.');
  fs.writeFileSync(path.join(base, 'rules', 'textures.md'), 'Follow colors.md for these.');
  fs.writeFileSync(usage, JSON.stringify({ skillUsage: { used: { lastUsedAt: LATER - DAY }, old: { lastUsedAt: LATER - 95 * DAY } } }));
});
afterEach(() => {
  if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = was;
});
const none: CleanDeps = { groups: async () => ({ groups: [] }), tasks: async () => ({ tasks: [] }), answer: async () => ({ answer: '' }), judge: async () => ({ why: '', better: 'same' }), coin: () => true };

test('unused means not in 90 days, and never something new, something with hooks, or a count that is missing', () => {
  const have = inventory(['skill never: does a thing'], LATER, usage);
  assert.deepEqual(have.unused, [{ kind: 'skill', name: 'never', does: 'does a thing' }, { kind: 'skill', name: 'old', does: '' }]);
  assert.deepEqual([have.skills, have.used], [3, 1]);
  assert.deepEqual(inventory([], Date.now(), usage).unused, [], 'too new to say');
  assert.deepEqual(inventory([], LATER, path.join(base, 'missing.json')).unused, []);
  const plugin = (name: string, dir: string) => { fs.mkdirSync(path.join(base, name, dir), { recursive: true }); return [{ installPath: path.join(base, name), installedAt: new Date(0).toISOString() }]; };
  fs.mkdirSync(path.join(base, 'plugins'));
  fs.writeFileSync(path.join(base, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'plain@m': plugin('plain', 'skills'), 'hooked@m': plugin('hooked', 'hooks'), 'off@m': plugin('off', 'skills') } }));
  fs.writeFileSync(path.join(base, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plain@m': true, 'hooked@m': true, 'off@m': false } }));
  assert.deepEqual(inventory([], LATER, usage).unused.filter((u) => u.kind === 'plugin').map((u) => u.name), ['plain@m']);
});

test('a rule another one leans on is left alone', () => {
  assert.deepEqual(inventory([], LATER, usage).rules.map((r) => r.name).sort(), ['short-commits.md', 'textures.md']);
});

test('a rule goes on the list only when it never helped in at least two tests, whichever side it was on', async () => {
  let flip = false;
  const rules = ['helps', 'idle', 'once'].map((name) => ({ name: `${name}.md`, text: name }));
  const scores = await testRules(rules, (without) => (without ? 'without' : 'with'), {
    ...none,
    tasks: async (rule) => ({ tasks: rule === 'once' ? ['a'] : ['a', 'b', 'c'] }),
    answer: async (_t, r) => ({ answer: r }),
    judge: async (rule, _t, a) => ({ why: '', better: rule === 'helps' ? (a === 'with' ? 'A' : 'B') : 'same' }),
    coin: () => (flip = !flip),
  });
  assert.deepEqual(scores.map((s) => [s.tests, s.helped, s.hurt]), [[3, 3, 0], [3, 0, 0], [1, 0, 0]]);
  const found = findings(inventory([], LATER, usage), scores, [{ title: 'Old stuff', why: 'Not needed.', names: ['old', 'used', 'made-up', 'old'] }]);
  assert.deepEqual(found.groups.map((g) => g.things), [[{ kind: 'rule', name: 'idle.md' }], [{ kind: 'skill', name: 'old' }]], 'never something that is used or that does not exist');
  assert.match(cleanText(found), /1\) The rule about idle[\s\S]*2\) Old stuff: Not needed\.\nold/);
});

test('putting away moves, undo brings back, and what came back is not suggested again', async () => {
  const flips: [string, boolean][] = [];
  const flip = async (id: string, on: boolean) => flips.push([id, on]);
  const things = [{ kind: 'skill' as const, name: 'old' }, { kind: 'rule' as const, name: 'colors.md' }, { kind: 'plugin' as const, name: 'p@m' }, { kind: 'skill' as const, name: 'gone' }];
  assert.equal(await putAway(things, 5, flip), 3);
  assert.equal(fs.existsSync(path.join(base, 'skills', 'old')), false);
  assert.deepEqual(await undo(flip), { back: 3, left: [] });
  assert.equal(fs.readFileSync(path.join(base, 'rules', 'colors.md'), 'utf8'), 'Three colours.');
  assert.deepEqual(flips, [['p@m', false], ['p@m', true]]);
  assert.ok(!inventory([], LATER, usage).unused.some((u) => u.name === 'old'));
  assert.equal(await undo(flip), null);
});

test('undo never overwrites something newer with the same name', async () => {
  await putAway([{ kind: 'skill', name: 'old' }], 6);
  fs.mkdirSync(path.join(base, 'skills', 'old'));
  fs.writeFileSync(path.join(base, 'skills', 'old', 'new'), '');
  assert.deepEqual(await undo(), { back: 0, left: ['old'] });
  assert.ok(fs.existsSync(path.join(base, 'skills', 'old', 'new')));
});

test('texts that ask for a cleanup, and ones that do not', () => {
  for (const t of ['/clean', 'clean up my skills', 'Can you clean up my old rules?']) assert.equal(readIntent(t).kind, 'clean', t);
  for (const t of ['/undo', 'undo the cleanup']) assert.equal(readIntent(t).kind, 'undo', t);
  for (const t of ['clean up my bakery site', 'undo that', 'which skills do I have']) assert.ok(!['clean', 'undo'].includes(readIntent(t).kind), t);
});

test('once a month it asks, by day, and nothing goes away without a yes', async () => {
  const no = async () => { throw new Error('not expected here'); };
  let now = new Date(2030, 0, 1, 12).getTime();
  fs.writeFileSync(path.join(base, 'rules', 'textures.md'), 'Paper.');
  const deps: ChatDeps = { addReel: no, plan: no, review: no, check: no, build: no, route: no, work: no, mend: async () => false, fit: no, attempt: no, now: () => now,
    clean: { ...none, tasks: async () => ({ tasks: ['a', 'b'] }), judge: async (rule) => ({ why: '', better: rule === 'Paper.' ? 'same' : 'A' }) } };
  const chat = new Chat(deps);
  let n = 0;
  const say = async (text: string) => {
    now += 1000;
    fs.mkdirSync(chatDir(), { recursive: true });
    fs.appendFileSync(path.join(chatDir(), 'in.jsonl'), JSON.stringify({ id: `c${n++}`, chat: 'o', text, ts: now }) + '\n');
    await chat.tick();
    for (let i = 0; i < 200 && chat.state.jobs.length; i++) await new Promise((r) => setTimeout(r, 10));
  };
  const texts = () => fs.readdirSync(path.join(chatDir(), 'out')).sort().map((f) => (JSON.parse(fs.readFileSync(path.join(chatDir(), 'out', f), 'utf8')) as { text: string }).text);
  await say('/help');
  now += 31 * DAY + 12 * 60 * 60_000;
  await chat.tick();
  assert.ok(!texts().some((t) => t.includes("It's been a month")), 'not at midnight');
  now += 12 * 60 * 60_000;
  await chat.tick();
  await chat.tick();
  assert.equal(texts().filter((t) => t.includes("It's been a month")).length, 1);
  await say('yes');
  assert.match(texts().at(-1)!, /The rule about textures[\s\S]*Want me to put it away\?/);
  assert.ok(fs.existsSync(path.join(base, 'rules', 'textures.md')));
  await say('yes');
  assert.match(texts().at(-1)!, /^Put 1 away\. New sessions start without it\./);
  assert.ok(!fs.existsSync(path.join(base, 'rules', 'textures.md')));
  await say('/undo');
  assert.ok(fs.existsSync(path.join(base, 'rules', 'textures.md')));
});
