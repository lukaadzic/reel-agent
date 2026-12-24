import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { pageText } from '../src/page.ts';
import { mailPath, mailScript, newAddress, readMail, readMailbox, writeMailbox } from '../src/mail.ts';

beforeEach(() => {
  process.env.REELS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-mail-'));
});

// Google's side, with one mailbox in it. Attachments and bodies come as bytes there.
function google(script: string, mails: Record<string, object>) {
  const asked: string[] = [];
  const Messages = {
    list: (_me: string, { q }: { q: string }) => (asked.push(q), { messages: Object.keys(mails).map((id) => ({ id })) }),
    get: (_me: string, id: string) => mails[id],
    Attachments: { get: () => ({ data: [...Buffer.from('%PDF')] }) },
  };
  const context = vm.createContext({
    Gmail: { Users: { Messages } },
    Utilities: { base64Encode: (b: number[]) => Buffer.from(b).toString('base64'), base64DecodeWebSafe: (s: string) => [...Buffer.from(s, 'base64url')], newBlob: (b: number[]) => ({ getDataAsString: () => Buffer.from(b).toString('utf8') }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
  });
  const doPost = vm.runInContext(`${script}\ndoPost`, context) as (e: object) => string;
  const http = (async (_url: string, init: { body: string }) => new Response(doPost({ postData: { contents: init.body } }))) as unknown as typeof fetch;
  return { http, asked };
}
const mailTo = (to: string, html: string, extra: object[] = []) => ({
  internalDate: '5',
  payload: { headers: [{ name: 'To', value: `<${to}>` }, { name: 'From', value: 'Maker "x" <hi@maker.dev>' }, { name: 'Subject', value: 'Your guide' }], mimeType: 'multipart/mixed', body: {}, parts: [{ mimeType: 'text/html', body: { data: [...Buffer.from(html)] } }, ...extra] },
});

test('reads only mail to the address it made, with links and PDFs', async () => {
  const { script, box } = mailScript(' Me.Too+Spam@gmail.com ');
  assert.equal(readMailbox(), null);
  assert.equal(newAddress(), null);
  const url = 'https://script.google.com/macros/s/abc-1_2/exec';
  writeMailbox({ ...box, url });
  assert.equal(fs.statSync(mailPath()).mode & 0o777, 0o600);
  const to = newAddress()!;
  assert.match(to, /^me\.too\+spam-[0-9a-f]{10}@gmail\.com$/);
  assert.notEqual(newAddress(), to);
  const pdf = { mimeType: 'application/octet-stream', filename: 'guide.PDF', body: { attachmentId: 'a', size: 4 } };
  const { http, asked } = google(script, {
    a: mailTo(to, '<style>x</style><p>Hi &amp; hello</p><a href="https://x.dev/g?a=1&amp;b=2">Get it</a>', [pdf]),
    b: mailTo('me.too@gmail.com', '<p>your bank</p>'),
  });
  const got = await readMail(to, [], undefined, http);
  assert.deepEqual(asked, [`to:${to}`]);
  assert.equal(got.length, 1);
  assert.deepEqual({ ...got[0], text: '' }, { id: 'a', at: 5, from: 'hi@maker.dev', text: '', links: ['https://x.dev/g?a=1&b=2'], pdfs: [Buffer.from('%PDF').toString('base64')] });
  assert.match(got[0]!.text, /^Your guide\n\nHi & hello/);
  assert.deepEqual(await readMail(to, ['a'], undefined, http), []);
});

test('the script answers nobody without the secret, and never for your real address', async () => {
  const { script, box: made } = mailScript('me+spam@gmail.com');
  const box = { ...made, url: 'https://script.google.com/macros/s/abc/exec' };
  const { http, asked } = google(script, { a: mailTo('me@gmail.com', 'private') });
  await assert.rejects(readMail('me+spam-0123456789@gmail.com', [], { ...box, secret: 'guess' }, http));
  for (const to of ['me@gmail.com', 'me+spam@gmail.com', 'me+spam-0123456789@gmail.com OR in:inbox', '']) await assert.rejects(readMail(to, [], box, http));
  assert.deepEqual(asked, []);
});

test('takes only a Gmail address and only a Google script', async () => {
  for (const bad of ['me@example.com', 'me', 'a b@gmail.com', "me+$&'@gmail.com"]) assert.throws(() => mailScript(bad), /Gmail address/);
  await assert.rejects(readMail('x', [], { address: 'me@gmail.com', secret: 's', url: 'https://evil.dev/macros/s/abc/exec' }), /no mailbox/);
});

test('a mail made to stall the reader does not', () => {
  const start = Date.now();
  for (const piece of ['<a ', '<a href="https://x', '<!--', '<script>', '<', '< ', '<a href="https://x.dev">', '&', '<p']) pageText(piece.repeat(500_000 / piece.length));
  assert.ok(Date.now() - start < 3000, `took ${Date.now() - start} ms`);
});

test('reads a page the way a person sees it', () => {
  assert.equal(pageText('<HEAD><title>no</title></HEAD><p>if a < b</p><!-- hidden --><SCRIPT>x()</SCRIPT><a class="b" href=\'https://x.dev/1\'>One <b>two</b></a><a href="/local">three</a><br>end'), 'if a < b\nOne two (https://x.dev/1) three \nend'.replace(' \n', '\n'));
});
