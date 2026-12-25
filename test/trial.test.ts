import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { Chat, chatDir } from '../src/chat.ts';
import type { ChatDeps } from '../src/chat.ts';
import { newMeta, reelDir, saveConfig, writeMeta } from '../src/store.ts';
import { canTry, goodPicture, trialDir } from '../src/trial.ts';
import { projectIndex } from '../src/brief.ts';

const CHAT = 'owner-1';
let shop = '';
let now = 0;
let n = 0;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();
function png(file: string, w = 1280, h = 900): string {
  const b = Buffer.alloc(24);
  b.write('\x89PNG\r\n\x1a\n', 0, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  fs.writeFileSync(file, b);
  return file;
}
beforeEach(() => {
  process.env.REELS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-trial-'));
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-projects-'));
  saveConfig({ projectsDir: projects });
  now = Date.now();
  shop = path.join(projects, 'shop');
  fs.mkdirSync(shop);
  fs.mkdirSync(path.join(projects, 'notes'));
  git(shop, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(shop, 'page.css'), 'a {}\n');
  fs.writeFileSync(path.join(shop, '.gitignore'), '.env\n');
  fs.writeFileSync(path.join(shop, '.env'), 'KEY=1\n');
  git(shop, 'add', '-A');
  git(shop, 'commit', '-qm', 'first');
  git(shop, 'config', 'user.name', 't');
  git(shop, 'config', 'user.email', 't@example.com');
  // The copy is committed by whoever you are, and in CI that is nobody.
  Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
});

const no = async () => { throw new Error('not expected here'); };
const deps = (over: Partial<ChatDeps> = {}): ChatDeps => ({
  addReel: async (url) => {
    const meta = { ...newMeta('AAA', url, new Date(now)), status: 'ready' as const };
    writeMeta(meta);
    fs.writeFileSync(path.join(reelDir('AAA'), 'brief.md'), 'x');
    return { ok: true, meta, brief: 'x' };
  },
  plan: async () => ({ overlap: '', message: 'Good one.', task: false, stands: false, gate: null, plan: { title: 'Row rules', where: '', steps: [{ what: 'Install it', command: 'install rows', lines: null }], source: '', caution: null } }),
  review: no, check: async () => ({ why: '', ok: true }), build: async () => ({ ok: true, message: 'Works.' }), route: no, work: no, mend: async () => false,
  fit: async () => ({ where: 'shop', what: 'Fix the rows on the page.' }),
  attempt: async (_fit, _about, copy, pictures) => {
    assert.equal(fs.existsSync(path.join(copy, '.env')), false, 'keys stay behind');
    assert.equal(git(copy, 'remote'), '', 'a push from the copy goes nowhere');
    fs.writeFileSync(path.join(copy, 'page.css'), 'a { color: red }\n');
    return { message: 'The rows line up now.', pictures: [
      { before: png(path.join(pictures, 'a.png')), after: png(path.join(pictures, 'b.png')), what: 'the rows' },
      { before: '/etc/hosts', after: path.join(pictures, 'b.png'), what: 'not a picture' },
    ] };
  },
  clean: { groups: no, tasks: no, answer: no, judge: no, coin: () => true },
  now: () => now,
  ...over,
});
async function send(chat: Chat, ...texts: string[]): Promise<void> {
  fs.mkdirSync(chatDir(), { recursive: true });
  for (const t of texts) {
    now += 1000;
    fs.appendFileSync(path.join(chatDir(), 'in.jsonl'), JSON.stringify({ id: `t${n++}`, chat: CHAT, text: t, ts: now }) + '\n');
    await chat.tick();
    for (let i = 0; i < 200 && chat.state.jobs.length; i++) await new Promise((r) => setTimeout(r, 25));
  }
}
function sent(): { text: string; photo?: string }[] {
  const out = path.join(chatDir(), 'out');
  return fs.existsSync(out) ? fs.readdirSync(out).sort().map((f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')) as { text: string; photo?: string }) : [];
}
const REEL = 'https://www.instagram.com/reel/AAA/';

test('after a setup it offers one try, shows before and after, and a second yes is only a new branch', async () => {
  const chat = new Chat(deps());
  await send(chat, REEL, 'yes');
  assert.match(sent().at(-1)!.text, /^Want me to try it on shop\?[\s\S]*Fix the rows/);
  await send(chat, 'yes');
  const [before, after, last] = sent().slice(-3);
  assert.deepEqual([before!.text, after!.text], ['Before: the rows', 'After: the rows']);
  assert.ok(before!.photo && after!.photo);
  assert.match(last!.text, /^The rows line up now\.\n\n1 file changed[\s\S]*Want to keep it\?/);
  assert.equal(git(shop, 'branch', '--format=%(refname:short)'), 'main', 'nothing in the project yet');
  await send(chat, 'yes');
  const branch = sent().at(-1)!.text.match(/try\/row-rules-\w{4}/)![0];
  assert.equal(git(shop, 'show', `${branch}:page.css`), 'a { color: red }');
  assert.equal(git(shop, 'branch', '--show-current'), 'main');
  assert.equal(git(shop, 'status', '--porcelain'), '');
  assert.equal(fs.readFileSync(path.join(shop, 'page.css'), 'utf8'), 'a {}\n');
});

test('no throws the copy away, and nothing changed means there is nothing to keep', async () => {
  const chat = new Chat(deps());
  await send(chat, REEL, 'yes', 'yes', 'no');
  assert.match(sent().at(-1)!.text, /copy's gone/);
  assert.equal(git(shop, 'branch', '--format=%(refname:short)'), 'main');
  assert.ok(fs.readdirSync(path.dirname(trialDir('x'))).every((id) => !fs.existsSync(path.join(trialDir(id), 'copy'))));
  const same = new Chat(deps({ attempt: async () => ({ message: 'It was fine already.', pictures: [] }) }));
  await send(same, REEL, 'yes', 'yes');
  assert.match(sent().at(-1)!.text, /nothing to keep/);
});

test('no offer when nothing fits, when the setup failed, or for a project that is not on the list', async () => {
  for (const over of [{ fit: async () => ({ where: '', what: '' }) }, { fit: async () => ({ where: '../elsewhere', what: 'x' }) }, { fit: async () => ({ where: 'notes', what: 'x' }) }, { fit: no }, { build: async () => ({ ok: false, message: 'Nope.' }) }] as Partial<ChatDeps>[]) {
    const chat = new Chat(deps(over));
    await send(chat, REEL, 'yes');
    assert.ok(!sent().some((m) => m.text.includes('Want me to try it')), JSON.stringify(sent()));
  }
});

test('your own words change what it tries', async () => {
  const seen: string[][] = [];
  const chat = new Chat(deps({ fit: async ({ history }) => { seen.push(history.map((h) => h.text)); return { where: 'shop', what: `round ${seen.length}` }; } }));
  await send(chat, REEL, 'yes', 'do the menu instead');
  assert.equal(seen[1]!.at(-1), 'do the menu instead');
  assert.equal(chat.state.open.filter((o) => o.next?.kind === 'try').length, 1);
  assert.match(sent().at(-1)!.text, /round 2/);
});

test('only git projects can be tried on, and only real pictures from its own folder are sent', () => {
  assert.deepEqual(canTry(projectIndex(path.dirname(shop))).map((p) => p.name), ['shop']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pics-'));
  assert.equal(goodPicture(png(path.join(dir, 'ok.png')), dir), true);
  assert.equal(goodPicture(png(path.join(dir, 'long.png'), 100, 9000), dir), false);
  fs.writeFileSync(path.join(dir, 'secret.png'), 'KEY=1');
  assert.equal(goodPicture(path.join(dir, 'secret.png'), dir), false);
  fs.symlinkSync(png(path.join(os.tmpdir(), `outside-${process.pid}.png`)), path.join(dir, 'link.png'));
  assert.equal(goodPicture(path.join(dir, 'link.png'), dir), false);
});
