// `reels setup`: everything from a fresh clone to the first shared reel. Each part checks whether it is already done, so
// running it again picks up where it stopped.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { styleText } from 'node:util';
import { chatDir, FIND, HELP, sendText } from './chat.ts';
import { findOnPath, run } from './exec.ts';
import { call, connect, readAccount } from './instagram.ts';
import { mailScript, newAddress, readMail, readMailbox, SCRIPT_URL, writeMailbox } from './mail.ts';
import { cliPath, DOMAIN, goLive, startChat, startIngest, TOOLS } from './service.ts';
import { home, loadConfig, saveConfig } from './store.ts';
import { checkToken, dress, makeBot, newCode, ownerChat, pair, readBot, startLink } from './telegram.ts';
import { readHook } from './webhook.ts';

export interface Io {
  say: (text: string) => void;
  ask: (question: string) => Promise<string>;
  secret: (question: string) => Promise<string>;   // nothing typed or pasted is shown
  open: (url: string) => Promise<unknown>;
  copy: (text: string) => Promise<unknown>;
  hand: (cmd: string, args: string[]) => void;     // lets another program use the terminal
  progress: (text: string) => void;
  close: () => void;
}

export function terminal(): Io {
  if (!process.stdin.isTTY) throw new Error('run this in a terminal, it asks you things');
  let hide = false;
  const output = new Writable({ write: (chunk, _enc, done) => (hide || process.stdout.write(chunk), done()) });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  rl.on('SIGINT', () => process.exit(130));
  return {
    say: (text) => console.log(text),
    ask: async (question) => (await rl.question(`${styleText('cyan', '?')} ${question} `)).trim(),
    secret: async (question) => {
      process.stdout.write(`${styleText('cyan', '?')} ${question} ${styleText('dim', '(stays hidden)')} `);
      hide = true;
      try {
        return (await rl.question('')).trim();
      } finally {
        hide = false;
        console.log();
      }
    },
    open: (url) => run('open', [url]).catch(() => console.log(url)),
    copy: (text) => run('pbcopy', [], { input: text }),
    hand: (cmd, args) => {
      rl.pause();
      process.stdin.setRawMode(false);
      spawnSync(cmd, args, { stdio: 'inherit' });
      process.stdin.setRawMode(true);
      rl.resume();
    },
    progress: (text) => void process.stdout.write(`\r\x1b[K${text}`),
    close: () => rl.close(),
  };
}

const MODELS = [
  { file: 'ggml-silero-v5.1.2.bin', from: 'ggml-org/whisper-vad', size: 885_098, sha256: '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf' },
  { file: 'ggml-large-v3-turbo-q5_0.bin', from: 'ggerganov/whisper.cpp', size: 574_041_195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' },
];
const modelPath = (file: string) => path.join(home(), 'models', file);
const missingModels = () => MODELS.filter(({ file, size }) => fs.statSync(modelPath(file), { throwIfNoEntry: false })?.size !== size);

export async function download(model: (typeof MODELS)[number], progress: Io['progress'], http: typeof fetch = fetch): Promise<void> {
  const res = await http(`https://huggingface.co/${model.from}/resolve/main/${model.file}`);
  if (!res.ok || !res.body) throw new Error(`could not download ${model.file}: the site answered ${res.status}`);
  const part = `${modelPath(model.file)}.part`;
  fs.mkdirSync(path.dirname(part), { recursive: true });
  const out = fs.openSync(part, 'w');
  const hash = createHash('sha256');
  let got = 0;
  try {
    for await (const chunk of res.body) {
      fs.writeSync(out, chunk);
      hash.update(chunk);
      got += chunk.length;
      progress(`  downloading ${model.file}: ${Math.floor((got / model.size) * 100)}%`);
    }
  } finally {
    fs.closeSync(out);
    progress('');
  }
  if (hash.digest('hex') !== model.sha256) {
    fs.rmSync(part);
    throw new Error(`${model.file} arrived damaged, run setup again`);
  }
  fs.renameSync(part, modelPath(model.file));
}

const signedIn = () => run('claude', ['auth', 'status', '--json']).then(({ stdout }) => (JSON.parse(stdout) as { loggedIn?: boolean }).loggedIn === true, () => false);
const missingTools = () => TOOLS.filter((t) => !findOnPath(t));

async function tools(io: Io): Promise<void> {
  const missing = missingTools();
  if (missing.length) throw new Error(`still missing: ${missing.join(', ')}. Run ./setup, it installs them`);
  for (const model of missingModels()) await download(model, io.progress);
  if (!await signedIn()) {
    io.say('Claude does the thinking, so sign in to it. A browser window opens.');
    io.hand('claude', ['auth', 'login']);
    if (!await signedIn()) throw new Error('Claude is not signed in yet');
  }
  if (!fs.existsSync(loadConfig().projectsDir)) {
    const dir = await io.ask('Which folder are your projects in? Drag it in here, or press Enter for ~/Projects:');
    const projectsDir = dir ? path.resolve(dir.replace(/\\ /g, ' ').replace(/^['"]|['"]$/g, '').replace(/^~(?=\/|$)/, os.homedir())) : loadConfig().projectsDir;
    fs.mkdirSync(projectsDir, { recursive: true });
    saveConfig({ projectsDir });
  }
}

async function until(io: Io, waiting: string, minutes: number, check: () => boolean): Promise<boolean> {
  for (let left = minutes * 60; left > 0; left--) {
    if (check()) return (io.progress(''), true);
    io.progress(`  ${waiting} (${Math.ceil(left / 60)} min left)`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  io.progress('');
  return check();
}

const USERNAME = /^@?[A-Za-z0-9._]{1,30}$/;

async function sayHi(io: Io): Promise<void> {
  const { username, owner } = readAccount()!;
  await startChat();
  await startIngest();
  io.say(`Connected to @${username}. Now text it "hi" from @${owner}, so it knows your chat.`);
  if (!await until(io, `waiting for your hi to @${username}`, 5, () => !!readAccount()?.ownerId)) throw new Error(`nothing arrived from @${owner}`);
}

// macOS draws the code itself. One character is two modules high, black on white whatever the terminal's colors are.
const QR = `function run([text]) {
  ObjC.import('CoreImage'); ObjC.import('AppKit');
  const f = $.CIFilter.filterWithName('CIQRCodeGenerator');
  f.setValueForKey($(text).dataUsingEncoding($.NSUTF8StringEncoding), 'inputMessage');
  const img = $.NSBitmapImageRep.alloc.initWithCIImage(f.outputImage), n = img.pixelsWide, rows = [];
  for (let y = 0; y < n; y++) { let row = ''; for (let x = 0; x < n; x++) row += img.colorAtXY(x, y).brightnessComponent < 0.5 ? '1' : '0'; rows.push(row); }
  return rows.join('\\n');
}`;
export async function qr(text: string): Promise<string> {
  const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', QR, text]);
  const rows = stdout.trim().split('\n').map((r) => `00${r}00`);
  const blank = '0'.repeat(rows[0].length);
  const all = [blank, ...rows, blank, ...(rows.length % 2 ? [blank] : [])];
  const lines: string[] = [];
  for (let y = 0; y < all.length; y += 2) lines.push(`  \x1b[30;107m${[...all[y]].map((a, x) => ' ▄▀█'[Number(a) * 2 + Number(all[y + 1][x])]).join('')}\x1b[0m`);
  return lines.join('\n');
}

// Telegram is mostly on the phone and this is on the Mac, so every link comes as a code to scan too.
const showLink = async (io: Io, link: string) => io.say(`\n${await qr(link).then((code) => `${code}\n\n`, () => '')}  ${styleText('bold', link)}\n`);

async function newBot(io: Io): Promise<string> {
  try {
    return await makeBot(async (link) => {
      io.say('\nScan this with your phone, or open the link if Telegram is on this Mac. Tap Start, then the button it sends you, then Create.');
      await showLink(io, link);
      io.progress('  waiting for your bot');
    }).finally(() => io.progress(''));
  } catch (err) {
    io.say(`That didn't work (${err instanceof Error ? err.message : 'unknown'}), so make the bot by hand:

  1. In Telegram, open @BotFather and send /newbot.
  2. Give it any name, and a username that ends in bot.
  3. It answers with a token. Copy it.
`);
    return io.secret('Paste the token:');
  }
}

async function telegram(io: Io): Promise<void> {
  io.say('You share reels to a Telegram bot that is only yours.');
  const token = await io.secret("Press Enter and I'll make it. Or paste a token, if you made one with @BotFather:") || await newBot(io);
  const username = await checkToken(token);
  const refused = await dress(token);
  io.say(refused.length ? `\nTelegram didn't take the ${refused.join(', ')}. The bot works without it.` : '\nGave your bot its picture, description and menu.');
  const code = newCode();
  io.say('\nNow scan or open this one and tap Start, so it knows you:');
  await showLink(io, startLink(username, code));
  io.say(`Doesn't open? Send ${styleText('bold', code)} to @${username}.`);
  await pair(token, username, code);
  await startChat();
  await startIngest();
  sendText(ownerChat(), HELP);
  sendText(ownerChat(), FIND);
  io.say('Connected.');
}

const homebrew = (io: Io, what: string[]) => {
  io.say(`Installing ${what.at(-1)}`);
  io.hand('brew', ['install', '--quiet', ...what]);
};

async function instagram(io: Io): Promise<void> {
  // Opens pages that scripts build, like Notion, in an empty profile. Only guides from creators need it.
  if (!fs.existsSync('/Applications/Google Chrome.app')) homebrew(io, ['--cask', 'google-chrome']);
  const half = readAccount();
  if (half && !half.ownerId) {
    const other = await io.ask(`It listens to @${half.owner}. Press Enter if that's you, or type your username:`);
    if (other) await connect(half.token, other);
    return sayHi(io);
  }
  io.say(`Your agent gets an Instagram account of its own. On your phone, about 5 minutes:

  1. In Instagram, hold your profile picture > Add account > Create new account. The name is up to you.
  2. In its settings: Account type and tools > Switch to professional account > Business. It's free.
  3. Follow it from your own account, and follow yourself back from it.
`);
  const owner = await io.ask('Your own Instagram username, the only one it will listen to:');
  if (!USERNAME.test(owner)) throw new Error('that is not an Instagram username');
  io.say(`
Now its key, from Meta. On this Mac, about 10 minutes. The page opens when you press Enter.

  1. Log in with Facebook. The first time, Meta has you sign up as a developer.
  2. Create app. Pick the use case "Manage messaging & content on Instagram", and connect or create a business portfolio.
  3. Use cases > Customize > API setup with Unified login > Create new configuration. Under Edit permissions, keep
     instagram_basic and instagram_manage_messages, remove the rest. Then Use this configuration.
  4. App roles > Roles > Add people > Instagram Tester, and add your agent's account. Accept it in the agent's Instagram:
     Settings > Apps and websites > Tester invites.
  5. Back in API setup, step 2: Generate token. Share only the agent's account, never your own. Copy the key.
`);
  await io.ask('Press Enter to open it.');
  await io.open('https://developers.facebook.com/apps/');
  await connect(await io.secret('Paste the key:'), owner);
  await sayHi(io);
}

// Newest shared reel in the inbox file, as a count, to see one arrive.
const shared = () => {
  const file = path.join(chatDir(), 'in.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => /"shared":"/.test(l)).length : 0;
};

async function sharing(io: Io): Promise<void> {
  const account = readAccount();
  if (!account) throw new Error('do the instagram part first');
  if (!findOnPath('ngrok')) homebrew(io, ['ngrok']);
  // The key knows which app it belongs to.
  const appId = String((await call(account.token, '/app', {}, null, fetch)).id);
  if (!/^\d+$/.test(appId)) throw new Error('Meta did not say which app the key belongs to');
  io.say('Instagram pushes shared reels to a web address, so this Mac needs one. ngrok gives you a free one that stays the same.\n');
  if (spawnSync('ngrok', ['config', 'check'], { stdio: 'ignore' }).status !== 0) {
    await io.open('https://dashboard.ngrok.com/get-started/your-authtoken');
    await run('ngrok', ['config', 'add-authtoken', await io.secret('Sign up on the page that opened, copy your authtoken and paste it:')]);
  }
  await io.open('https://dashboard.ngrok.com/domains');
  const domain = (await io.ask('Copy your domain from the page that opened, like something.ngrok-free.dev:')).replace(/^https:\/\/|\/$/g, '').toLowerCase();
  if (!DOMAIN.test(domain)) throw new Error('that is not a domain, it looks like something.ngrok-free.dev');
  const settings = `https://developers.facebook.com/apps/${appId}/settings/basic/`;
  await io.open(settings);
  const address = await goLive(appId, await io.secret('On the Meta page that opened, click Show next to App secret, copy it and paste it:'), domain);
  await io.copy(`${address}/privacy`);
  io.say(`
Your address works. Last bit on Meta, about 1 minute:

  1. On the same page, paste into Privacy policy URL. It's on your clipboard: ${address}/privacy
  2. Save changes, then Publish in the menu on the left, and Publish. Nobody else can use the app, but Meta only
     delivers reels for a published one.
`);
  await io.ask('Press Enter when it is published.');
  const before = shared();
  io.say(`Now share a reel to @${account.username} in Instagram.`);
  if (await until(io, 'waiting for your first reel', 10, () => shared() > before)) io.say('It arrived. The answer comes as a DM in about a minute.');
  else io.say(`No reel arrived. Check that ${settings} shows the app as published, then share one again.`);
}

async function mail(io: Io): Promise<void> {
  io.say(`Some creators only send their guide by email. Give the agent a spam address and it reads those too.
Any Gmail works, and yours with a tag is easiest: if you are you@gmail.com, use you+spam@gmail.com.
Creators will see the part before the +, so make a new Gmail if you'd rather keep yours to yourself.
`);
  const address = await io.ask('Spam address, or Enter to skip:');
  if (!address) return;
  const { script, box } = mailScript(address);
  await io.copy(script);
  await io.open('https://script.google.com/create');
  await io.ask(`
A new Apps Script project is open in your browser, about 3 minutes. Use the account that gets this mail.

  1. Click into the code, select all of it and paste. The script is on your clipboard.
  2. Click the gear on the left (Project Settings) and tick Show "appsscript.json" manifest file in editor.

Press Enter when both are done.`);
  await io.copy(fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'gmail.json'), 'utf8'));
  const url = await io.ask(`
  3. Back in the editor, open appsscript.json, select all of it and paste. The clipboard has the new text.
  4. Save with Cmd+S, then Deploy > New deployment. Next to Select type pick Web app, then Deploy.
  5. Authorize access. Google warns that it doesn't know the app, because you just made it: Advanced > Go to project.
     It asks for one thing, to view your email.
  6. Copy the Web app URL and paste it here:`);
  if (!SCRIPT_URL.test(url)) throw new Error('that is not the Web app URL, it starts with https://script.google.com/macros/s/ and ends with /exec');
  box.url = url;
  await readMail(newAddress(box)!, [], box);
  writeMailbox(box);
  saveConfig({ spamEmail: address.toLowerCase() });
  io.say('It works. Each creator who asks gets an address of their own, and the agent reads only what comes to those.');
}

const hasServer = (tool: string) => run(tool, ['mcp', 'get', 'reels']).then(() => true, () => false);
async function agents(io: Io): Promise<void> {
  for (const [tool, name, extra] of [['claude', 'Claude Code', ['--scope', 'user']], ['codex', 'Codex', []]] as const) {
    if (!findOnPath(tool) || await hasServer(tool)) continue;
    if (!/^y/i.test(await io.ask(`Let ${name} look up your reels too? y/N`))) continue;
    await run(tool, ['mcp', 'add', ...extra, 'reels', '--', path.join(findOnPath('node')!, 'node'), cliPath, 'mcp']);
  }
}

interface Part { name: string; title: string; minutes: string; optional?: true; done: () => boolean | Promise<boolean>; run: (io: Io) => Promise<void> }
export const PARTS: Part[] = [
  { name: 'tools', title: 'Tools and speech models', minutes: '5 min', done: async () => !missingTools().length && !missingModels().length && fs.existsSync(loadConfig().projectsDir) && await signedIn(), run: tools },
  { name: 'telegram', title: 'A chat with your agent', minutes: '1 min', done: () => !!readBot() || !!readAccount()?.ownerId, run: telegram },
  { name: 'instagram', title: 'An Instagram account of its own, for guides creators only send by DM', minutes: '15 min', optional: true, done: () => !!readAccount()?.ownerId, run: instagram },
  { name: 'sharing', title: 'Sharing reels to it in Instagram DMs', minutes: '5 min', optional: true, done: () => !!readHook()?.callback, run: sharing },
  { name: 'mail', title: 'Guides sent by email', minutes: '3 min', optional: true, done: () => !!readMailbox()?.url, run: mail },
  { name: 'agents', title: 'Your reels in Claude Code and Codex', minutes: '10 sec', optional: true, done: () => hasServer('claude'), run: agents },
];

export async function setup(io: Io, only?: string, parts: Part[] = PARTS): Promise<void> {
  if (only && !parts.some((p) => p.name === only)) throw new Error(`there is no part called ${only}, pick one of: ${parts.map((p) => p.name).join(', ')}`);
  for (const [i, part] of parts.entries()) {
    // The extras only run when you name one.
    if (only ? part.name !== only : part.optional) continue;
    const head = styleText('bold', part.optional ? part.title : `${i + 1}/${parts.filter((p) => !p.optional).length} ${part.title}`);
    if (!only && await part.done()) {
      io.say(`${styleText('green', '✓')} ${head}`);
      continue;
    }
    io.say(`\n${head} ${styleText('dim', `${part.minutes}`)}\n`);
    try {
      await part.run(io);
    } catch (err) {
      // A required part stops here. Running setup again starts with it.
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(`${part.title}: ${why}\nTo try again: pnpm reels setup${only || part.optional ? ` ${part.name}` : ''}`);
    }
  }
  if (only === 'instagram') io.say('\nTo share reels to it in Instagram DMs too: pnpm reels setup sharing');
  if (only) return;
  const name = readBot()?.username ?? readAccount()?.username;
  if (name) io.say(`\nAll set. Share a reel to @${name}, read the plan it texts you, and reply yes, skip, or what to change.`);
  const extras: string[] = [];
  for (const p of parts) if (p.optional && !await p.done()) extras.push(`  pnpm reels setup ${p.name.padEnd(10)} ${p.title}, ${p.minutes}`);
  if (extras.length) io.say(`\nExtras for later, all optional:\n${extras.join('\n')}`);
}

export async function status(parts: Part[] = PARTS): Promise<boolean> {
  let ok = true;
  for (const part of parts) {
    const done = await part.done();
    ok &&= done || !!part.optional;
    console.log(done ? `${styleText('green', '✓')} ${part.title}` : `${part.optional ? '-' : styleText('red', '✗')} ${part.title}: pnpm reels setup ${part.name}`);
  }
  return ok;
}
