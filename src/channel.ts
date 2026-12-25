// What every way to reach you shares: messages go into chat/in.jsonl, and the files in chat/out/ are delivered in order.
import fs from 'node:fs';
import path from 'node:path';
import { chatDir } from './chat.ts';

export type Json = Record<string, unknown>;
export type Fetch = typeof fetch;

export class ApiError extends Error {
  retry: boolean;
  waitMs: number;
  constructor(message: string, retry: boolean, waitMs = 60_000) {
    super(message);
    this.retry = retry;
    this.waitMs = waitMs;
  }
}

export interface Line { id: string; chat: string | null; ts: number; text: string; shared: string | null; unreadable?: boolean }

export function writeIn(line: Line): void {
  fs.mkdirSync(chatDir(), { recursive: true, mode: 0o700 });
  fs.appendFileSync(path.join(chatDir(), 'in.jsonl'), JSON.stringify(line) + '\n', { mode: 0o600 });
}

// Break at a blank line, then a line, then a space.
export function split(text: string, maxBytes: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (Buffer.byteLength(rest) > maxBytes) {
    let cut = 0;
    let bytes = 0;
    for (const ch of rest) {
      bytes += Buffer.byteLength(ch);
      if (bytes > maxBytes) break;
      cut += ch.length;
    }
    const head = rest.slice(0, cut);
    const at = ['\n\n', '\n', ' '].map((s) => head.lastIndexOf(s)).find((i) => i > cut / 3) ?? cut;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return rest ? [...parts, rest] : parts;
}

// Sends what waits in out/ for one channel. mine says whether a chat is on it, because you can have both.
export async function deliver(mine: (chat: string) => boolean, maxBytes: number, post: (text: string, photo?: string) => Promise<unknown>): Promise<void> {
  const out = path.join(chatDir(), 'out');
  if (!fs.existsSync(out)) return;
  for (const f of fs.readdirSync(out).filter((x) => x.endsWith('.json')).sort()) {
    const file = path.join(out, f);
    const { chat, text, photo } = JSON.parse(fs.readFileSync(file, 'utf8')) as { chat: string; text: string; photo?: string };
    if (!mine(chat)) continue;
    const parts = split(text, maxBytes);
    try {
      while (parts.length) {
        await post(parts[0]!, photo);
        parts.shift();
        // Keep only what is left, so a retry does not send the first half twice.
        if (parts.length) fs.writeFileSync(file, JSON.stringify({ chat, text: parts.join('\n\n') }), { mode: 0o600 });
      }
      fs.rmSync(file);
    } catch (err) {
      if (err instanceof ApiError && err.retry) throw err;
      // Refused for good, for example on Instagram more than 24 hours after your last message.
      fs.renameSync(file, `${file}.failed`);
      console.error(`not delivered: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

export async function loop(step: () => Promise<void>, everyMs: number): Promise<never> {
  let last = '';
  for (;;) {
    let wait = everyMs;
    try {
      await step();
      last = '';
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (text !== last) console.error(text);
      last = text;
      wait = err instanceof ApiError ? err.waitMs : 60_000;
    }
    await new Promise((r) => setTimeout(r, wait));
  }
}
