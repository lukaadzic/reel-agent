#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { addReel, ingestInbox, isInboxBlocked } from './ingest.ts';
import { home, loadConfig } from './store.ts';
import { runChat } from './chat.ts';
import { runGuide } from './guide.ts';
import { ownerMessages, readAccount, runInstagram } from './instagram.ts';
import { mailPath } from './mail.ts';
import { botPath, runTelegram } from './telegram.ts';
import { CHAT_LABEL, LABEL, startIngest, TUNNEL_LABEL, unload } from './service.ts';
import { setup, status, terminal } from './setup.ts';
import { hookPath, keepAddress, readHook, serveHook } from './webhook.ts';

const USAGE = `usage: pnpm reels <command>

  setup [part]     set it up, or do one part: tools, telegram, and the extras instagram, sharing, mail, agents
  status           what is set up and what is not
  add <url>        read a reel by hand and print the brief
  off              stop the agent and delete its keys from this Mac

  mcp              the MCP server, started by your coding agent
  inbox            start reading links from the text file set as inboxPath in config.json
  shape            what Instagram sends for your latest message, for debugging`;

async function main(argv: string[]): Promise<void> {
  const [cmd, arg] = argv;
  if (cmd === 'setup') {
    const io = terminal();
    try {
      await setup(io, arg);
    } finally {
      io.close();
    }
  } else if (cmd === 'status') {
    if (!await status()) process.exitCode = 1;
  } else if (cmd === 'mcp') {
    const { serveMcp } = await import('./mcp.ts');
    serveMcp();
  } else if (cmd === 'ingest') {
    const result = JSON.stringify(await ingestInbox());
    // A read stuck behind a macOS permission prompt pins a thread that even process.exit()
    // waits on, and launchd starts no new run while this one lives. Only a kill gets out.
    if (isInboxBlocked()) process.stdout.write(`${result}\n`, () => process.kill(process.pid, 'SIGKILL'));
    else console.log(result);
  } else if (cmd === 'add' && arg) {
    // The 45 s default suits an agent's tool call; at the terminal, wait for the brief.
    const r = await addReel(arg, { waitMs: 30 * 60_000 });
    if (!r.ok) {
      console.error(r.reason);
      process.exitCode = 1;
    } else if (r.brief) {
      console.log(r.brief);
    } else {
      console.log(`${r.meta.id}: ${r.meta.status}${r.meta.error ? ` (${r.meta.error})` : ''}`);
    }
  } else if (cmd === 'inbox') {
    if (!loadConfig().inboxPath) throw new Error(`set inboxPath in ${path.join(home(), 'config.json')} first`);
    await startIngest();
    console.log(`it runs when the file changes and every 5 minutes, log at ${path.join(home(), 'ingest.log')}`);
  } else if (cmd === 'chat') {
    const hook = readHook();
    if (hook) serveHook(hook);
    await Promise.all([runTelegram(), runInstagram(), runChat(), runGuide(), ...(hook ? [keepAddress()] : [])]);
  } else if (cmd === 'shape') {
    // What Instagram sends for your latest message, with every link shortened to its host and path start.
    const account = readAccount();
    if (!account) throw new Error('not set up yet');
    const { messages } = await ownerMessages(account);
    console.log(JSON.stringify(messages.at(-1) ?? 'no messages from you yet', null, 2).replace(/https?:[^"]+/g, (u) => `${u.slice(0, 60)}… (${u.length} characters)`));
  } else if (cmd === 'off') {
    for (const label of [LABEL, CHAT_LABEL, TUNNEL_LABEL]) await unload(label);
    fs.rmSync(botPath(), { force: true });
    fs.rmSync(path.join(home(), 'instagram.json'), { force: true });
    fs.rmSync(hookPath(), { force: true });
    fs.rmSync(mailPath(), { force: true });
    console.log('The agent is off and its keys are deleted from this Mac. Your reels and briefs are still in ~/ReelBriefs.');
  } else {
    console.error(USAGE);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
