import { createHash } from 'node:crypto';

export type ParsedUrl = { ok: true; url: string; id: string } | { ok: false; reason: string };

const HOSTS = new Set(['instagram.com', 'www.instagram.com']);
const MARKERS = new Set(['reel', 'reels', 'p', 'share']);
// A reel shared in a DM arrives as a signed link to the video file on one of Meta's own media hosts.
export const isMediaHost = (host: string): boolean => host === 'lookaside.fbsbx.com' || /\.(cdninstagram\.com|fbcdn\.net)$/.test(host);
const SEGMENT = /^[A-Za-z0-9_.-]+$/;

// The other places reels come from. Each pattern is the whole path, so nothing else on these sites gets in.
const OTHERS: [prefix: string, host: RegExp, path: RegExp][] = [
  ['yt', /^(?:(?:www|m)\.)?youtube\.com$/, /^\/shorts\/([\w-]{11})\/?$/],
  ['tt', /^(?:(?:www|m)\.)?tiktok\.com$/, /^\/@[\w.-]{1,40}\/(?:video|photo)\/(\d{5,25})\/?$/],
  ['tt', /^(?:(?:www|m)\.)?tiktok\.com$/, /^\/t\/([A-Za-z0-9]{5,20})\/?$/],
  ['tt', /^v[mt]\.tiktok\.com$/, /^\/([A-Za-z0-9]{5,20})\/?$/],
];
// Asking a creator for a guide works on Instagram only. The same name on another app can be someone else.
export const isInstagram = (url: string): boolean => URL.canParse(url) && (HOSTS.has(new URL(url).hostname) || isMediaHost(new URL(url).hostname));

export function parseReelUrl(line: string): ParsedUrl {
  let u: URL;
  try {
    u = new URL(line.trim());
  } catch {
    return { ok: false, reason: 'not a URL' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'not https' };
  if (u.username || u.password || u.port) return { ok: false, reason: 'credentials or port in URL' };
  if (isMediaHost(u.hostname)) {
    const asset = u.searchParams.get('asset_id');
    // Without an asset id, the path names the file; the rest of the query is a signature that changes.
    const id = asset && /^\d{1,40}$/.test(asset) ? asset : createHash('sha256').update(u.pathname).digest('hex').slice(0, 20);
    return { ok: true, url: u.href, id: `dm-${id}` };
  }
  for (const [prefix, host, path] of OTHERS) {
    const id = host.test(u.hostname) && path.exec(u.pathname)?.[1];
    if (id) return { ok: true, url: `https://${u.hostname}${u.pathname}`, id: `${prefix}-${id}` };
  }
  if (!HOSTS.has(u.hostname)) return { ok: false, reason: 'not an Instagram, TikTok or YouTube Shorts link' };
  const segments = u.pathname.split('/').filter(Boolean);
  if (!segments.every((s) => SEGMENT.test(s) && s !== '.' && s !== '..')) {
    return { ok: false, reason: 'unexpected characters in path' };
  }
  // The id follows the last marker that has a segment after it, so /reel/X/embed/ is X, not embed.
  const marker = segments.findLastIndex((s, i) => MARKERS.has(s) && i < segments.length - 1);
  if (marker < 0) return { ok: false, reason: 'not a reel, post or share link' };
  return { ok: true, url: `https://www.instagram.com/${segments.join('/')}/`, id: segments[marker + 1] };
}
