#!/usr/bin/env node
// Rebuilds src/data/gallery-pool.json: the photos the homepage carousel draws
// from. The source is my Yhotos gallery, read the same way a visitor's browser
// reads it (public album pages and the public JSON behind them). No login and
// no secrets. Photos that are not public never appear in what it returns.
//
//   npm run gallery:refresh        then commit the changed JSON
//
// The build never talks to the gallery. It only reads the committed file, so a
// deploy cannot fail or go empty because the gallery was unreachable.
//
// The pool is a stable sample: photos are ordered by a hash of their id and
// the first POOL_SIZE are kept. A refresh therefore keeps almost every photo
// it had before and only swaps in a share of what is new, which keeps the
// image URLs warm in the CDN cache instead of rotating the whole set.

import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const ORIGIN = (process.env.YHOTOS_ORIGIN || 'https://yhotos.yashnilay.ca').replace(/\/+$/, '');
const POOL_SIZE = Number(process.env.GALLERY_POOL_SIZE || 600);
const OUT = new URL('../src/data/gallery-pool.json', import.meta.url);
// Names itself plainly. The gallery turns away clients that hide what they are.
const USER_AGENT = 'yashnilay-site-gallery/1';
const GAP_MS = 250;        // pause between requests: about four a second
const PER_PAGE = 120;      // the largest page the gallery serves
const MAX_REQUESTS = 600;  // a runaway guard, far above what a full pass needs

let requests = 0;
let last = 0;

async function get(path, accept) {
  for (let attempt = 1; ; attempt += 1) {
    if (++requests > MAX_REQUESTS) throw new Error(`stopped after ${MAX_REQUESTS} requests`);
    const wait = last + GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    const res = await fetch(ORIGIN + path, {
      headers: { 'user-agent': USER_AGENT, accept },
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    if (res.ok) return res.text();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 4) throw new Error(`${res.status} for ${path}`);
    const after = Number(res.headers.get('retry-after'));
    const pause = Number.isFinite(after) && after > 0 ? Math.min(after, 120) : attempt * 5;
    console.warn(`  ${res.status} for ${path}, waiting ${pause}s`);
    await new Promise((r) => setTimeout(r, pause * 1000));
  }
}

// Walk the album pages from the front page down, collecting each album's id.
async function findAlbums() {
  const queue = ['/'];
  const seen = new Set(queue);
  const albums = new Map();
  while (queue.length) {
    const path = queue.shift();
    const html = await get(path, 'text/html');
    for (const m of html.matchAll(/href="(\/a\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)(?:[?#][^"]*)?"/g)) {
      if (!seen.has(m[1])) { seen.add(m[1]); queue.push(m[1]); }
    }
    if (!path.startsWith('/a/')) continue;
    const island = html.match(/<script\b[^>]*\bid="gallery-data"[^>]*>([\s\S]*?)<\/script>/);
    if (!island) continue;                       // an album that only holds other albums
    const data = JSON.parse(island[1]);
    if (typeof data.album === 'string' && /^[0-9a-f-]{36}$/.test(data.album)) {
      albums.set(data.album, path);
    }
  }
  return albums;
}

// "/i/<hash>/small.avif 640w, /i/<hash>/medium.avif 1280w, ..." -> the hash of one size
function hashOf(srcset, size, ext) {
  if (typeof srcset !== 'string') return null;
  const m = srcset.match(new RegExp(`/i/([0-9a-f]{64})/${size}\\.${ext}(?=\\s|,|$)`));
  return m ? m[1] : null;
}

function record(photo) {
  const image = photo && photo.image;
  if (!image || photo.video) return null;
  if (typeof photo.id !== 'string' || !/^[a-z2-7]{12}$/.test(photo.id)) return null;
  const width = Number(image.width);
  const height = Number(image.height);
  if (!(width > 0) || !(height > 0)) return null;
  const avif = image.avif && image.avif.all;
  const jpeg = image.jpeg && image.jpeg.all;
  const hashes = [
    hashOf(avif, 'small', 'avif'), hashOf(jpeg, 'small', 'jpeg'),
    hashOf(avif, 'medium', 'avif'), hashOf(jpeg, 'medium', 'jpeg'),
  ];
  if (hashes.some((h) => !h)) return null;       // too small to have both sizes, or not a still
  return [photo.id, caption(photo.title), width, height, ...hashes];
}

// Camera and upload file names ("DSC08174", "20230101193823-77551134.jpg")
// make poor alt text. Keep a title only when it reads like words.
function caption(title) {
  if (typeof title !== 'string') return '';
  const t = title.trim().slice(0, 80);
  if (!/[A-Za-z]/.test(t)) return '';
  if (/\.(jpe?g|png|heic|tiff?|arw|dng)$/i.test(t)) return '';
  if (/\d{3,}/.test(t) && !/\s/.test(t)) return '';
  return t;
}

async function photosOf(album) {
  const out = [];
  for (let page = 1; page; ) {
    const body = await get(`/api/v1/albums/${album}/photos?per_page=${PER_PAGE}&page=${page}`, 'application/json');
    const data = JSON.parse(body);
    for (const photo of data.photos || []) {
      const r = record(photo);
      if (r) out.push(r);
    }
    page = Number.isInteger(data.next_page) && data.next_page > page ? data.next_page : 0;
  }
  return out;
}

const albums = await findAlbums();
if (!albums.size) throw new Error('no public albums found');
console.log(`${albums.size} public albums`);

const byId = new Map();
for (const [id, path] of albums) {
  const photos = await photosOf(id);
  for (const p of photos) byId.set(p[0], p);
  console.log(`  ${String(photos.length).padStart(5)}  ${path}`);
}

const all = [...byId.values()];
if (all.length < Math.min(POOL_SIZE, 100)) {
  throw new Error(`only ${all.length} usable photos found; leaving the pool file as it was`);
}
const rank = (id) => createHash('sha256').update(id).digest('hex');
const pool = all
  .map((p) => [rank(p[0]), p])
  .sort((a, b) => (a[0] < b[0] ? -1 : 1))
  .slice(0, POOL_SIZE)
  .map(([, p]) => p);

// One photo per line keeps the diff of a refresh readable.
const lines = pool.map((p) => '    ' + JSON.stringify(p));
const json = '{\n'
  + `  "origin": ${JSON.stringify(ORIGIN)},\n`
  + '  "fields": ["id", "title", "width", "height", "smallAvif", "smallJpeg", "mediumAvif", "mediumJpeg"],\n'
  + '  "photos": [\n' + lines.join(',\n') + '\n  ]\n'
  + '}\n';
await writeFile(OUT, json);
console.log(`${pool.length} of ${all.length} public photos written to src/data/gallery-pool.json (${requests} requests)`);
