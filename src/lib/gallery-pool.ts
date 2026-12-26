// The homepage carousel's photos. They live in my Yhotos gallery; this file
// turns the committed pool (src/data/gallery-pool.json, rebuilt with
// `npm run gallery:refresh`) into the image URLs the carousel uses.
//
// Yhotos addresses every rendition by the hash of its own bytes:
//   <origin>/i/<hash>/small.avif     640 px on the long edge, about 15-25 KB
//   <origin>/i/<hash>/medium.avif    1280 px on the long edge, about 30-70 KB
// with a JPEG of each size for browsers that cannot decode AVIF. The URLs
// never change for a given photo and are cached for a year, so a returning
// visitor and the CDN both keep them.
import pool from '../data/gallery-pool.json';

export type GalleryRow = [id: string, title: string, width: number, height: number,
  smallAvif: string, smallJpeg: string, mediumAvif: string, mediumJpeg: string];

export type GalleryPhoto = {
  id: string;
  alt: string;
  /** Size of the tile rendition, for layout before the image arrives. */
  width: number;
  height: number;
  /** Tile image, and the JPEG to fall back to. */
  src: string;
  fallback: string;
  /** Lightbox image, and the JPEG to fall back to. */
  fullSrc: string;
  fullFallback: string;
};

const ORIGIN: string = pool.origin;
const ROWS = pool.photos as unknown as GalleryRow[];
const TILE_EDGE = 640;

const at = (hash: string, file: string) => `${ORIGIN}/i/${hash}/${file}`;

function tileSize(width: number, height: number): [number, number] {
  const scale = TILE_EDGE / Math.max(width, height);
  if (scale >= 1) return [width, height];
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

export function toPhoto(row: GalleryRow): GalleryPhoto {
  const [id, title, w, h, smallAvif, smallJpeg, mediumAvif, mediumJpeg] = row;
  const [width, height] = tileSize(w, h);
  return {
    id,
    alt: title || 'Photograph',
    width,
    height,
    src: at(smallAvif, 'small.avif'),
    fallback: at(smallJpeg, 'small.jpeg'),
    fullSrc: at(mediumAvif, 'medium.avif'),
    fullFallback: at(mediumJpeg, 'medium.jpeg'),
  };
}

/** `count` photos picked at random from the pool, in random order. */
export function samplePool(count: number): GalleryPhoto[] {
  const rows = ROWS.slice();
  for (let i = rows.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows.slice(0, count).map(toPhoto);
}

/**
 * What the browser downloads to add more photos after the page has loaded
 * (served as /gallery-pool.json). AVIF only: the JPEG hashes would double the
 * file, and a browser without AVIF simply keeps the photos baked into the page.
 */
export function clientPool() {
  return {
    origin: ORIGIN,
    photos: ROWS.map(([id, title, w, h, smallAvif, , mediumAvif]) => {
      const [width, height] = tileSize(w, h);
      return [id, title, width, height, smallAvif, mediumAvif];
    }),
  };
}
