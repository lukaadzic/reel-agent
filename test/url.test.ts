import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReelUrl } from '../src/url.ts';

const ok: [string, string, string][] = [
  ['https://www.instagram.com/reel/C2mwxDYvQju/?igsh=abc#x', 'https://www.instagram.com/reel/C2mwxDYvQju/', 'C2mwxDYvQju'],
  ['  https://instagram.com/reels/C2mwxDYvQju\r', 'https://www.instagram.com/reels/C2mwxDYvQju/', 'C2mwxDYvQju'],
  ['https://www.instagram.com/some.user/reel/C2mwxDYvQju/', 'https://www.instagram.com/some.user/reel/C2mwxDYvQju/', 'C2mwxDYvQju'],
  ['https://www.instagram.com/share/reel/BAbc123_-x/', 'https://www.instagram.com/share/reel/BAbc123_-x/', 'BAbc123_-x'],
  ['https://www.instagram.com/p/Cabc123/', 'https://www.instagram.com/p/Cabc123/', 'Cabc123'],
  ['https://www.instagram.com/reel/C2mwxDYvQju/embed/', 'https://www.instagram.com/reel/C2mwxDYvQju/embed/', 'C2mwxDYvQju'],
  ['https://www.instagram.com/share/TOK1/', 'https://www.instagram.com/share/TOK1/', 'TOK1'],
  ['https://youtube.com/shorts/tPEE9ZwTmy0?si=abc', 'https://youtube.com/shorts/tPEE9ZwTmy0', 'yt-tPEE9ZwTmy0'],
  ['https://www.tiktok.com/@some.one/video/6718335390845095173?_r=1', 'https://www.tiktok.com/@some.one/video/6718335390845095173', 'tt-6718335390845095173'],
  ['https://vm.tiktok.com/ZMabc123/', 'https://vm.tiktok.com/ZMabc123/', 'tt-ZMabc123'],
  ['https://www.tiktok.com/t/ZTabc123/', 'https://www.tiktok.com/t/ZTabc123/', 'tt-ZTabc123'],
];

for (const [input, url, id] of ok) {
  test(`accepts ${JSON.stringify(input)}`, () => {
    assert.deepEqual(parseReelUrl(input), { ok: true, url, id });
  });
}

test('a shared video link keeps its signature and is named by its asset id', () => {
  const url = 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=123&signature=abc';
  assert.deepEqual(parseReelUrl(url), { ok: true, url, id: 'dm-123' });
  const cdn = (sig: string) => parseReelUrl(`https://scontent-lga3-1.cdninstagram.com/o1/v/a.mp4?oh=${sig}`) as { id: string };
  assert.match(cdn('1').id, /^dm-[0-9a-f]{20}$/);
  assert.equal(cdn('1').id, cdn('2').id);
});

const bad = [
  'https://www.youtube.com/watch?v=tPEE9ZwTmy0',
  'https://www.youtube.com/redirect?q=https://evil.com',
  'https://www.youtube.com/shorts/tPEE9ZwTmy0/../../redirect',
  'https://www.tiktok.com/@a/video/1/../../x',
  'https://vm.tiktok.com/',
  'https://vm.tiktok.com.evil.com/ZMabc123/',
  'http://vm.tiktok.com/ZMabc123/',
  'https://lookaside.fbsbx.com.evil.com/?asset_id=1',
  'https://evilcdninstagram.com/a.mp4',
  'http://lookaside.fbsbx.com/?asset_id=1',
  'http://www.instagram.com/reel/abc/',
  'https://evil.com/reel/abc/',
  'https://www.instagram.com.evil.com/reel/abc/',
  'https://user@www.instagram.com/reel/abc/',
  'https://www.instagram.com/vercel/',
  'https://www.instagram.com/reel/%2e%2e/x/',
  'https://www.instagram.com/reel/',
  '--exec=rm',
  '',
  'hello',
];

for (const input of bad) {
  test(`rejects ${JSON.stringify(input)}`, () => {
    const r = parseReelUrl(input);
    assert.equal(r.ok, false);
    if (!r.ok) assert.ok(r.reason.length > 0);
  });
}
