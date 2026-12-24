// What keeps the agent running: three launchd jobs of your own user, one that works through reels, one that chats, and one tunnel if you use Instagram DMs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { chatDir } from './chat.ts';
import { run } from './exec.ts';
import { call } from './instagram.ts';
import { home, loadConfig } from './store.ts';
import { PORT, registerAddress, subscribe, writeHook } from './webhook.ts';

export const LABEL = 'com.reelbriefs.ingest';
export const CHAT_LABEL = 'com.reelbriefs.chat';
export const TUNNEL_LABEL = 'com.reelbriefs.tunnel';
export const plistPath = (label: string) => path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
export const TOOLS = ['yt-dlp', 'ffmpeg', 'ffprobe', 'whisper-cli', 'claude'];
export const cliPath: string = path.join(import.meta.dirname, 'cli.ts');

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const str = (s: string) => `<string>${esc(s)}</string>`;

// Kept running, or with periodic every five minutes, and at once when the inbox file changes, if there is one.
export function buildPlist(o: { label?: string; args: string[]; periodic?: boolean; inboxPath?: string | null; logPath: string; pathEnv: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(o.label ?? LABEL)}
  <key>ProgramArguments</key><array>${o.args.map(str).join('')}</array>
  ${o.inboxPath ? `<key>WatchPaths</key><array>${str(o.inboxPath)}</array>
  ` : ''}${o.periodic ? '<key>StartInterval</key><integer>300</integer>' : '<key>KeepAlive</key><true/>'}
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key>${str(o.logPath)}
  <key>StandardErrorPath</key>${str(o.logPath)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${str(o.pathEnv)}</dict>
</dict>
</plist>
`;
}

export function findOnPath(tool: string, pathEnv: string = process.env.PATH ?? ''): string | null {
  for (const dir of pathEnv.split(':').filter(Boolean)) {
    try {
      fs.accessSync(path.join(dir, tool), fs.constants.X_OK);
      return dir;
    } catch {
      // not in this directory
    }
  }
  return null;
}

async function load(label: string, xml: string): Promise<void> {
  const file = plistPath(label);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, xml);
  const domain = `gui/${process.getuid!()}`;
  await run('launchctl', ['bootout', domain, file]).catch(() => {});
  for (let tries = 0; ; tries++) {
    try {
      await run('launchctl', ['bootstrap', domain, file]);
      return;
    } catch (err) {
      // bootout can still be settling
      if (tries === 4) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

export async function unload(label: string): Promise<void> {
  await run('launchctl', ['bootout', `gui/${process.getuid!()}`, plistPath(label)]).catch(() => {});
  fs.rmSync(plistPath(label), { force: true });
}

function nodeAndPath(): { nodePath: string; pathEnv: string } {
  const dirs = TOOLS.map((t) => ({ t, dir: findOnPath(t) }));
  const missing = dirs.filter((d) => !d.dir).map((d) => d.t);
  if (missing.length) throw new Error(`not found on PATH: ${missing.join(', ')}`);
  // process.execPath is a versioned Cellar path that a Homebrew upgrade deletes; the PATH entry is a stable symlink.
  const nodeDir = findOnPath('node');
  const nodePath = nodeDir ? path.join(nodeDir, 'node') : process.execPath;
  // launchd starts with a bare PATH; node's own dir covers tools that are node scripts.
  const pathEnv = [...new Set([...dirs.map((d) => d.dir!), path.dirname(nodePath), '/usr/bin', '/bin'])].join(':');
  return { nodePath, pathEnv };
}

// Tries again what Instagram refused at first, and reads links from inboxPath in config.json for those who set one.
export async function startIngest(): Promise<void> {
  const { nodePath, pathEnv } = nodeAndPath();
  await load(LABEL, buildPlist({ args: [nodePath, cliPath, 'ingest'], periodic: true, inboxPath: loadConfig().inboxPath, logPath: path.join(home(), 'ingest.log'), pathEnv }));
}

export async function startChat(): Promise<void> {
  fs.mkdirSync(chatDir(), { recursive: true, mode: 0o700 });
  const { nodePath, pathEnv } = nodeAndPath();
  await load(CHAT_LABEL, buildPlist({ label: CHAT_LABEL, args: [nodePath, cliPath, 'chat'], logPath: path.join(home(), 'chat.log'), pathEnv }));
}

export const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

// Lets Instagram push shared reels here: starts the tunnel, then tells Meta its address. Returns that address.
export async function goLive(appId: string, appSecret: string, domain: string): Promise<string> {
  await call(`${appId}|${appSecret}`, `/${appId}/subscriptions`, {}, null, fetch); // a wrong secret stops here, before anything is opened
  writeHook({ appId, appSecret, verifyToken: randomBytes(24).toString('hex'), callback: null });
  await startChat();
  const dir = findOnPath('ngrok')!;
  await load(TUNNEL_LABEL, buildPlist({
    label: TUNNEL_LABEL, args: [path.join(dir, 'ngrok'), 'http', `127.0.0.1:${PORT}`, `--url=https://${domain}`, '--log=stdout', '--log-level=warn'],
    logPath: path.join(home(), 'tunnel.log'), pathEnv: `${dir}:/usr/bin:/bin:/usr/sbin`,
  }));
  for (let tries = 0; tries < 20; tries++) {
    await new Promise((r) => setTimeout(r, 1000));
    const callback = await registerAddress();
    if (callback) {
      await subscribe();
      return new URL(callback).origin;
    }
  }
  throw new Error(`the tunnel did not start, see ${path.join(home(), 'tunnel.log')}. If it says the authtoken is wrong, copy it again from dashboard.ngrok.com and run: ngrok config add-authtoken <token>`);
}
