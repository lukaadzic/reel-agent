// Guides that creators send by email. Each creator gets an address of their own, made from your spam address with a random
// tag, so mail to it can only come from them or whoever they gave it to. Everything else in your mailbox stays out of reach:
// scripts/gmail.gs runs in your Google account and answers only for those addresses.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod/v4';
import { addresses } from './fence.ts';
import { pageText } from './page.ts';
import { home } from './store.ts';

export interface Mailbox { address: string; secret: string; url: string | null }
export interface Mail { id: string; at: number; from: string; text: string; links: string[]; pdfs: string[] }

const GMAIL = /^[a-z0-9.]+(?:\+[a-z0-9-]+)?@(?:gmail|googlemail)\.com$/;
export const SCRIPT_URL = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
export const mailPath = (): string => path.join(home(), 'mail.json');

export function readMailbox(): Mailbox | null {
  try {
    return JSON.parse(fs.readFileSync(mailPath(), 'utf8')) as Mailbox;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export function writeMailbox(box: Mailbox): void {
  const tmp = `${mailPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(box, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, mailPath());
}

const split = (address: string): [string, string] => {
  const [name, host] = address.split('@') as [string, string];
  return [`${name}${name.includes('+') ? '-' : '+'}`, host];
};

// Null when there is no mailbox to read, so the plain spam address is given out instead.
export function newAddress(box: Mailbox | null = readMailbox()): string | null {
  if (!box?.url) return null;
  const [name, host] = split(box.address);
  return `${name}${randomBytes(5).toString('hex')}@${host}`;
}

// The script for your Google account, and the mailbox to save once it answers. Until then the old one stays in use.
export function mailScript(address: string): { script: string; box: Mailbox } {
  const mine = address.trim().toLowerCase();
  if (!GMAIL.test(mine)) throw new Error('give a Gmail address, for example you+spam@gmail.com');
  const [name, host] = split(mine);
  const secret = randomBytes(32).toString('hex');
  const pattern = `${name.replace(/[.+]/g, '\\$&')}[0-9a-f]{10}@${host.replaceAll('.', '\\.')}`;
  const script = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'gmail.gs'), 'utf8').replace('__SECRET__', secret).replace('__ADDRESS__', () => pattern);
  return { script, box: { address: mine, secret, url: null } };
}

const Answer = z.object({
  mail: z.array(z.object({ id: z.string(), at: z.number(), from: z.string(), subject: z.string(), html: z.string(), text: z.string(), pdfs: z.array(z.string()) })),
});

// One mail at a time, the oldest that is not in seen.
export async function readMail(to: string, seen: string[] = [], box: Mailbox | null = readMailbox(), http: typeof fetch = fetch): Promise<Mail[]> {
  if (!box?.url || !SCRIPT_URL.test(box.url)) throw new Error('no mailbox is set up');
  const res = await http(box.url, { method: 'POST', body: JSON.stringify({ secret: box.secret, to, seen }), signal: AbortSignal.timeout(60_000) });
  const answer = Answer.safeParse(await res.json().catch(() => null));
  if (!answer.success) throw new Error('the Gmail script did not answer as expected');
  return answer.data.mail.map(({ id, at, from, subject, html, text: written, pdfs }) => {
    const text = `${subject}\n\n${html ? pageText(html) : written}`.slice(0, 30_000);
    const sender = /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from;
    return { id, at, from: sender.replace(/[^\w.@+-]/g, '').slice(0, 80), text, links: addresses(text).filter((l) => l.startsWith('https://')), pdfs };
  });
}
