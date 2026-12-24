// Opens a link a stranger sent and returns its text. The code does this, not a model, so nothing written on a page
// can make the agent visit another address with your details in it.
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { run } from './exec.ts';
import { isPublic } from './rules.ts';

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_PDF = 10 * 1024 * 1024;
const MAX_TEXT = 30_000;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export function safeUrl(raw: string, base?: string): URL {
  const url = new URL(raw, base);
  if (url.protocol !== 'https:' || url.port || url.username || url.password) throw new Error('not a plain https link');
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.')) throw new Error('not a public site');
  return url;
}

// Checks the address that is really connected to, so a name cannot point somewhere else after the check.
const lookup: net.LookupFunction = (host, options, done) => {
  dns.lookup(host, { ...options, all: true }, (err, found) => {
    if (err) return done(err, '');
    if (!found.length || !found.every((a) => isPublic(a.address))) return done(new Error('not a public site'), '');
    if (options.all) done(null, found);
    else done(null, found[0]!.address, found[0]!.family);
  });
};

const get = (url: URL) => new Promise<IncomingMessage>((resolve, reject) => {
  https.get(url, { lookup, signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'Mozilla/5.0', accept: 'text/html,text/plain,*/*', 'accept-encoding': 'identity' } }, resolve).on('error', reject);
});

// The only way out for the browser below: encrypted connections to public addresses. Its pages run a stranger's scripts, and
// those must not reach this Mac or your network, whatever name they use for it.
export function openGate(): Promise<http.Server> {
  const gate = http.createServer((_req, res) => res.writeHead(403).end());
  gate.on('connect', (req, client: net.Socket, head) => {
    client.on('error', () => {});
    const [, host = '', port] = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? '') ?? [];
    if (port !== '443' || (net.isIP(host) && !isPublic(host))) return void client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    const site = net.connect({ host, port: 443, lookup });
    site.on('connect', () => {
      client.write('HTTP/1.1 200 OK\r\n\r\n');
      site.write(head);
      site.pipe(client).pipe(site);
    });
    site.on('error', () => client.destroy());
    client.on('close', () => site.destroy());
  });
  return new Promise((resolve) => gate.listen(0, '127.0.0.1', () => resolve(gate)));
}

// For pages that scripts build, like Notion and the links of DM bots. A new, empty profile each time: none of your logins are in it.
async function browse(url: URL): Promise<string> {
  const gate = await openGate();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'page-'));
  try {
    const { stdout } = await run(CHROME, [
      '--headless', `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', '--use-mock-keychain',
      `--proxy-server=http://127.0.0.1:${(gate.address() as net.AddressInfo).port}`, '--proxy-bypass-list=<-loopback>', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--virtual-time-budget=15000', '--timeout=25000', '--dump-dom', url.href,
    ], { timeoutMs: 45_000 });
    return pageText(stdout.slice(0, MAX_BYTES));
  } finally {
    gate.close();
    gate.closeAllConnections();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const UNSEEN = new Set(['script', 'style', 'noscript', 'svg', 'head']);
const TAG = /<(\/?)([a-z][a-z0-9]*)|<[!?]/iy;
// Goes through the page once. Patterns that look ahead for a closing tag take minutes on a page made to stall them.
function withoutTags(html: string): string {
  const lower = html.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  const unclosed = new Set<string>();
  const out: string[] = [];
  let href = '';
  for (let at = 0; at < html.length;) {
    const open = html.indexOf('<', at);
    if (open < 0) return out.join('') + html.slice(at);
    out.push(html.slice(at, open));
    TAG.lastIndex = open;
    const tag = TAG.exec(html);
    if (!tag) {
      out.push('<');
      at = open + 1;
      continue;
    }
    const comment = html.startsWith('<!--', open);
    const end = html.indexOf(comment ? '-->' : '>', open);
    if (end < 0) return out.join('');
    at = end + (comment ? 3 : 1);
    const name = tag[2]?.toLowerCase() ?? '';
    if (!tag[1] && UNSEEN.has(name) && !unclosed.has(name)) {
      const close = lower.indexOf(`</${name}`, at);
      if (close < 0) unclosed.add(name);
      else at = close;
    }
    if (name === 'a') {
      if (href) out.push(` (${href}) `);
      href = tag[1] ? '' : /\bhref\s*=\s*["'](https:\/\/[^"']+)["']/i.exec(html.slice(open, end))?.[1] ?? '';
    }
    out.push(name === 'br' || (tag[1] && /^(?:p|div|li|h\d|tr|pre)$/.test(name)) ? '\n' : ' ');
  }
  return out.join('');
}

export function pageText(html: string): string {
  return withoutTags(html)
    .replace(/&(?:#(\d{1,6})|(\w+));/g, (all, n: string | undefined, name: string) => (n ? String.fromCodePoint(Math.min(Number(n), 0x10ffff)) : ENTITIES[name] ?? all))
    .replace(/[^\S\n]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

// The pages people send that have a plain text version somewhere else.
function plainVersion(url: URL): URL {
  const doc = url.hostname === 'docs.google.com' && /^\/document\/d\/([\w-]+)/.exec(url.pathname);
  if (doc) return new URL(`https://docs.google.com/document/d/${doc[1]}/export?format=txt`);
  const repo = url.hostname === 'github.com' && /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.pathname);
  return repo ? new URL(`https://raw.githubusercontent.com/${repo[1]}/${repo[2]}/HEAD/README.md`) : url;
}

// pdf: the file itself, unopened, because a parser on this Mac is something a stranger's file could attack.
export interface Page { url: string; text: string; pdf?: string }

export async function readPage(link: string): Promise<Page> {
  let url = plainVersion(safeUrl(link));
  for (let hop = 0; hop < 6; hop++) {
    const res = await get(url);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      url = plainVersion(safeUrl(res.headers.location, url.href));
      continue;
    }
    const type = String(res.headers['content-type'] ?? '');
    const html = /^text\/html/.test(type);
    const inBrowser = async () => {
      const text = await browse(url);
      // Also what a "prove you are human" page looks like. That is for you to answer, so you get the link.
      if (text.length < 200) throw new Error('the site only shows it to a person');
      return { url: url.href, text: text.slice(0, MAX_TEXT) };
    };
    // Some link services answer 404 and let a script find the page.
    if (status === 404 && html) {
      res.destroy();
      return inBrowser();
    }
    const pdf = /^application\/pdf/.test(type);
    if (status !== 200 || !(pdf || /^(?:text\/|application\/json)/.test(type))) {
      res.destroy();
      throw new Error(status === 200 ? `it is a file (${type.slice(0, 60)})` : `the site answered ${status}`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of res as AsyncIterable<Buffer>) {
      chunks.push(c);
      if ((size += c.length) > (pdf ? MAX_PDF : MAX_BYTES)) break;
    }
    if (pdf) {
      if (size > MAX_PDF) throw new Error('the PDF is too big');
      return { url: url.href, text: '', pdf: Buffer.concat(chunks).toString('base64') };
    }
    const body = Buffer.concat(chunks).toString('utf8');
    const text = html ? pageText(body) : body.trim();
    if (html && text.length < 200) return inBrowser();
    return { url: url.href, text: text.slice(0, MAX_TEXT) };
  }
  throw new Error('it redirects too often');
}
