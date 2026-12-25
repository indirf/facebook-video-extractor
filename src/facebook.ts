import { existsSync, readFileSync } from "node:fs";

/*
 * Facebook video reader.
 *
 * Facebook's public video page (www.facebook.com/watch/?v=<id> or /reel/<id>) carries the player
 * data as JSON: "browser_native_hd_url" and "browser_native_sd_url" are complete MP4 files with
 * sound (H.264 + AAC). The request must send `accept: text/html`, otherwise Facebook answers with
 * an empty shell. No login and no cookies are used, so only public videos work.
 *
 * Facebook's video CDN (*.fbcdn.net) sends `Access-Control-Allow-Origin: *`, so the visitor's
 * browser downloads the file directly. /api/dl is only a fallback.
 */

export type Variant = {
  url: string;
  label: "HD" | "SD";
  ext: "mp4";
  size?: number; // bytes
  codec?: "H.264" | "VP9" | "AV1" | "HEVC";
  width?: number;
  height?: number;
};

export type VideoResult = {
  id: string;
  kind: "video" | "reel";
  title: string;
  owner: string;
  thumbnail: string;
  durationMs?: number;
  variants: Variant[]; // best first
};

export class FbError extends Error {
  code: "invalid_url" | "not_found" | "private" | "no_media" | "blocked" | "busy" | "upstream";

  constructor(code: "invalid_url" | "not_found" | "private" | "no_media" | "blocked" | "busy" | "upstream", message: string) {
    super(message);
    this.code = code;
  }
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36";
// fb.watch answers 400 to a full desktop Chrome user agent without the browser's other headers,
// but redirects a short one normally; only the redirect lookups use it.
const SHORT_UA = "Mozilla/5.0 Chrome/142";
const FB_HOST = /(^|\.)(facebook\.com|fb\.com|fb\.watch)$/i;

const toUrl = (input: string): URL | null => {
  const raw = input.trim();
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
};

/** Video id from a direct Facebook link, or null when the link has to be followed first. */
export function parseVideoId(input: string): { id: string; kind: VideoResult["kind"] } | null {
  const raw = input.trim();
  if (/^\d{8,20}$/.test(raw)) return { id: raw, kind: "video" };
  const url = toUrl(raw);
  if (!url || !FB_HOST.test(url.hostname)) return null;
  const p = url.pathname;
  let m = p.match(/^\/reels?\/(\d{8,20})/);
  if (m) return { id: m[1], kind: "reel" };
  const v = url.searchParams.get("v") ?? url.searchParams.get("video_id");
  if (v && /^\d{8,20}$/.test(v) && /^\/(watch|video\.php|story\.php|watch\/live)?\/?$/.test(p)) return { id: v, kind: "video" };
  m = p.match(/\/videos\/(?:[^/]+\/)*?(\d{8,20})\/?$/) ?? p.match(/\/videos\/(\d{8,20})/);
  if (m) return { id: m[1], kind: "video" };
  return null;
}

/** Short and share links (fb.watch/…, facebook.com/share/v/…, /share/r/…) are followed, Facebook hosts only. */
export async function resolveVideo(input: string): Promise<{ id: string; kind: VideoResult["kind"] } | null> {
  const direct = parseVideoId(input);
  if (direct) return direct;
  const url = toUrl(input);
  if (!url || !FB_HOST.test(url.hostname)) return null;
  const isShort = /fb\.watch$/i.test(url.hostname) || /^\/share\/(v|r|reel|video)\//.test(url.pathname) || /^\/share\/[A-Za-z0-9]+\/?$/.test(url.pathname);
  if (!isShort) return null;
  let next = url.hostname.endsWith("fb.watch") ? `https://fb.watch${url.pathname}` : `https://www.facebook.com${url.pathname}`;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(next, { redirect: "manual", headers: { "user-agent": SHORT_UA, accept: "text/html" }, signal: AbortSignal.timeout(7_000), cache: "no-store" });
      const loc = res.headers.get("location");
      if (!loc) return null;
      const abs = new URL(loc, next);
      if (!FB_HOST.test(abs.hostname)) return null;
      // Facebook sometimes sends a share link through its login page; the target sits in ?next=
      const inner = abs.searchParams.get("next");
      const found = parseVideoId(abs.href) ?? (inner ? parseVideoId(inner) : null);
      if (found) return found;
      next = abs.href;
    } catch {
      return null;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ page parsing */

const unescapeJson = (s: string) => {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return s.replace(/\\\//g, "/");
  }
};

const decodeHtml = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

const JSTR = '"((?:[^"\\\\]|\\\\.)*)"';

/** The player block for this video: the HD/SD keys followed (within a few KB) by "id":"<id>". */
function playerBlock(html: string, id: string): { hd?: string; sd?: string } | null {
  const re = new RegExp(`"browser_native_(hd|sd)_url":(?:${JSTR}|null)`, "g");
  const blocks: { at: number; hd?: string; sd?: string }[] = [];
  for (const m of html.matchAll(re)) {
    const at = m.index ?? 0;
    let b = blocks.find((x) => Math.abs(x.at - at) < 6_000);
    if (!b) blocks.push((b = { at }));
    if (m[2]) b[m[1] as "hd" | "sd"] = unescapeJson(m[2]);
  }
  if (!blocks.length) return null;
  const mine = blocks.find((b) => html.slice(b.at, b.at + 6_000).includes(`"id":"${id}"`));
  const b = mine ?? (blocks.length === 1 ? blocks[0] : null);
  return b && (b.hd || b.sd) ? b : null;
}

function firstMatch(html: string, re: RegExp): string {
  const m = html.match(re);
  return m ? unescapeJson(m[1]) : "";
}

const clean = (s: string, max = 140) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

function parsePage(html: string, id: string, kind: VideoResult["kind"]): VideoResult | null {
  const block = playerBlock(html, id);
  if (!block) return null;
  const owner =
    firstMatch(html, new RegExp(`"owner_as_page":\\{"name":${JSTR}`)) ||
    firstMatch(html, new RegExp(`"owner":\\{"__typename":"(?:User|Page)","id":"\\d+","name":${JSTR}`));
  // <title> is the post text followed by " | <page>"; the page's "message" blocks also include
  // related videos (their order changes with the language), so they are only a fallback.
  let pageTitle = decodeHtml(html.match(/<title>([^<]*)/)?.[1] ?? "").trim();
  for (const tail of [` | ${owner}`, " | Facebook"]) if (tail.length > 3 && pageTitle.endsWith(tail)) pageTitle = pageTitle.slice(0, -tail.length).trim();
  const generic = !pageTitle || /^(facebook|video|watch|reels?)$/i.test(pageTitle);
  const title = (generic ? "" : pageTitle) || firstMatch(html, new RegExp(`"message":\\{"text":${JSTR}`));
  const thumbnail =
    firstMatch(html, new RegExp(`"preferred_thumbnail":\\{"image":\\{"uri":${JSTR}`)) ||
    decodeHtml(html.match(/<meta property="og:image" content="([^"]*)"/)?.[1] ?? "");
  const dur = Number(html.match(/"playable_duration_in_ms":(\d+)/)?.[1]);
  const variants: Variant[] = [];
  if (block.hd) variants.push({ url: block.hd, label: "HD", ext: "mp4" });
  if (block.sd && block.sd !== block.hd) variants.push({ url: block.sd, label: "SD", ext: "mp4" });
  // Facebook now gives almost every video a /reel/ address, so only the visitor's own link decides the label.
  const isReel = kind === "reel";
  return {
    id,
    kind: isReel ? "reel" : "video",
    title: clean(title.split("\n")[0] || "") || "Facebook videosu",
    owner: clean(owner, 80),
    thumbnail,
    durationMs: Number.isFinite(dur) && dur > 0 ? dur : undefined,
    variants,
  };
}

async function fetchPage(url: string): Promise<{ status: number; html: string; final: string }> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml", "accept-language": "tr-TR,tr;q=0.9,en;q=0.6", "sec-fetch-mode": "navigate" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    return { status: res.status, html: await res.text(), final: res.url };
  } catch {
    throw new FbError("upstream", "Facebook'a şu anda ulaşılamıyor. Lütfen biraz sonra tekrar deneyin.");
  }
}

async function readVideo(id: string, kind: VideoResult["kind"]): Promise<VideoResult> {
  const urls = kind === "reel" ? [`https://www.facebook.com/reel/${id}`, `https://www.facebook.com/watch/?v=${id}`] : [`https://www.facebook.com/watch/?v=${id}`, `https://www.facebook.com/reel/${id}`];
  let sawLogin = false;
  for (const u of urls) {
    const { status, html, final } = await fetchPage(u);
    if (status >= 500) throw new FbError("upstream", "Facebook şu anda yanıt vermiyor. Lütfen biraz sonra tekrar deneyin.");
    if (/\/login\b|checkpoint/.test(final)) {
      sawLogin = true;
      continue;
    }
    const r = parsePage(html, id, kind);
    if (r) return r;
  }
  if (sawLogin) throw new FbError("private", "Bu video herkese açık değil. Yalnızca herkese açık Facebook videoları indirilebilir.");
  throw new FbError("not_found", "Video bulunamadı. Silinmiş, gizli ya da yalnızca arkadaşlara açık olabilir.");
}

const VIDEO_CODECS: Record<string, Variant["codec"]> = { avc1: "H.264", avc3: "H.264", vp09: "VP9", av01: "AV1", hvc1: "HEVC", hev1: "HEVC" };

/**
 * Size, codec and frame size of a file from its first 4 KB. Facebook's MP4 files keep the index
 * (moov) at the start, so the video sample entry (avc1 / vp09 / av01 …) with its width and height
 * is inside the first kilobyte. Content-Range carries the full size.
 */
async function probe(v: Variant): Promise<void> {
  try {
    const r = await fetch(v.url, { headers: { "user-agent": UA, range: "bytes=0-4095" }, signal: AbortSignal.timeout(6_000), cache: "no-store" });
    if (!r.ok) return;
    const total = Number(r.headers.get("content-range")?.split("/")[1]) || (r.status === 200 ? Number(r.headers.get("content-length")) : 0);
    if (total) v.size = total;
    const buf = Buffer.from(await r.arrayBuffer());
    const s = buf.toString("latin1");
    for (let p = s.indexOf("stsd"); p >= 0; p = s.indexOf("stsd", p + 4)) {
      const type = s.slice(p + 16, p + 20);
      const codec = VIDEO_CODECS[type];
      if (!codec || p + 46 > buf.length) continue;
      v.codec = codec;
      const t = p + 16; // position of the sample entry type
      const w = buf.readUInt16BE(t + 28);
      const h = buf.readUInt16BE(t + 30);
      if (w && h) {
        v.width = w;
        v.height = h;
      }
      break;
    }
  } catch {
    /* size and codec stay unknown; the download still works */
  }
}

/* ------------------------------------------------------------------ cache, queue, takedowns */

// fbcdn links carry their own expiry (oe=…), usually a few hours or more; 20 minutes stays well inside it.
const CACHE_TTL_MS = 20 * 60 * 1000;
const CACHE_MAX = 10_000;
const cache = new Map<string, { at: number; value: VideoResult }>();

let blocked: Set<string> | null = null;
function blockedIds(): Set<string> {
  if (blocked) return blocked;
  const ids = (process.env.BLOCKED_VIDEO_IDS ?? "").split(",");
  try {
    const file = `${process.cwd()}/data/blocked-videos.txt`;
    if (existsSync(file)) ids.push(...readFileSync(file, "utf8").split(/\r?\n/));
  } catch {
    /* ignore */
  }
  blocked = new Set(ids.map((s) => s.replace(/#.*/, "").trim()).filter((s) => /^\d+$/.test(s)));
  return blocked;
}

const MAX_INFLIGHT = 16;
const MAX_QUEUE = 300;
const QUEUE_WAIT_MS = 10_000;
let inflight = 0;
let upstreamCalls = 0;
const waiters: (() => void)[] = [];
const pending = new Map<string, Promise<VideoResult>>();
const busy = () => new FbError("busy", "Şu anda yoğunluk var. Lütfen birkaç saniye sonra tekrar deneyin.");

async function acquireSlot(): Promise<void> {
  if (inflight < MAX_INFLIGHT) {
    inflight++;
    return;
  }
  if (waiters.length >= MAX_QUEUE) throw busy();
  await new Promise<void>((resolve, reject) => {
    const wake = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const i = waiters.indexOf(wake);
      if (i >= 0) waiters.splice(i, 1);
      reject(busy());
    }, QUEUE_WAIT_MS);
    waiters.push(wake);
  });
}

function releaseSlot() {
  const next = waiters.shift();
  if (next) next();
  else inflight--;
}

export async function getVideo(id: string, kind: VideoResult["kind"] = "video"): Promise<VideoResult> {
  if (blockedIds().has(id)) throw new FbError("blocked", "Bu video, hak sahibinin talebi üzerine İndirf üzerinden indirilemez.");
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const running = pending.get(id);
  if (running) return running;
  const job = (async () => {
    await acquireSlot();
    try {
      upstreamCalls++;
      const result = await readVideo(id, kind);
      if (!result.variants.length) throw new FbError("no_media", "Bu gönderide indirilebilir bir video bulunamadı.");
      await Promise.all(result.variants.map(probe));
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(id, { at: Date.now(), value: result });
      return result;
    } finally {
      releaseSlot();
    }
  })();
  pending.set(id, job);
  job.finally(() => pending.delete(id)).catch(() => {});
  return job;
}

/** Live numbers for monitoring (used by /api/health). */
export const fbStats = () => ({ inflight, queued: waiters.length, cached: cache.size, pending: pending.size, upstreamCalls });
