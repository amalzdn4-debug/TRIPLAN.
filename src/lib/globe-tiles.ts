/**
 * Loads NASA GIBS tiles (WMTS, EPSG:4326) in the browser and stitches them into canvases the WebGL
 * globe uses as textures: one whole-Earth image per layer, and a 3×3-tile detail block around the view.
 */
import { NASA_GIBS } from "@/config/globe";
import { TILE_PX, tileCols, tileDeg, type TileRegion } from "./globe-math";

type Layer = { layer: string; format: string; time: string | null };

export function tileUrl(l: Layer, level: number, row: number, col: number): string {
  const q = new URLSearchParams({
    SERVICE: "WMTS",
    REQUEST: "GetTile",
    VERSION: "1.0.0",
    LAYER: l.layer,
    STYLE: "default",
    TILEMATRIXSET: NASA_GIBS.tileMatrixSet,
    TILEMATRIX: String(level),
    TILEROW: String(row),
    TILECOL: String(col),
    FORMAT: l.format,
  });
  if (l.time) q.set("TIME", l.time);
  return `${NASA_GIBS.endpoint}?${q.toString()}`;
}

/** Small LRU cache + a limit on parallel downloads (kind to NASA's servers and to phones). */
const cache = new Map<string, Promise<HTMLImageElement | null>>();
const MAX_CACHE = 160;
let active = 0;
const queue: (() => void)[] = [];
const runNext = () => {
  while (active < 6 && queue.length) queue.shift()!();
};

export function loadTile(url: string): Promise<HTMLImageElement | null> {
  const hit = cache.get(url);
  if (hit) {
    cache.delete(url);
    cache.set(url, hit);
    return hit;
  }
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    queue.push(() => {
      active++;
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      const done = (ok: boolean) => {
        active--;
        runNext();
        resolve(ok ? img : null);
      };
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = url;
    });
    runNext();
  });
  cache.set(url, p);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string);
  p.then((img) => {
    if (!img) cache.delete(url); // retry a failed tile next time
  });
  return p;
}

const canvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

/** Whole Earth (2048 × 1024) for one layer; null if most tiles failed (then the local image stays). */
export async function composeBase(l: Layer, level = NASA_GIBS.baseLevel): Promise<HTMLCanvasElement | null> {
  const cols = tileCols(level);
  const T = tileDeg(level);
  const rows = Math.ceil(180 / T);
  const raw = canvas(cols * TILE_PX, rows * TILE_PX);
  const ctx = raw.getContext("2d")!;
  let ok = 0;
  await Promise.all(
    Array.from({ length: rows * cols }, async (_, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const img = await loadTile(tileUrl(l, level, r, c));
      if (img) {
        ctx.drawImage(img, c * TILE_PX, r * TILE_PX, TILE_PX, TILE_PX);
        ok++;
      }
    }),
  );
  if (ok < (rows * cols) / 2) return null;
  const pxPerDeg = TILE_PX / T;
  const out = canvas(2048, 1024);
  out.getContext("2d")!.drawImage(raw, 0, 0, 360 * pxPerDeg, 180 * pxPerDeg, 0, 0, 2048, 1024);
  return out;
}

/** The 3×3 detail block for a region; missing tiles are filled from the whole-Earth image. */
export async function composeRegion(l: Layer, r: TileRegion, base: HTMLCanvasElement | null, isCurrent: () => boolean): Promise<HTMLCanvasElement | null> {
  const out = canvas(r.cols * TILE_PX, r.rows * TILE_PX);
  const ctx = out.getContext("2d")!;
  if (base) {
    // Under-paint with the base image (so a missing tile never shows as a hole).
    const ppd = out.width / r.spanLng;
    const x0 = (-180 - r.lng0) * ppd;
    const y0 = (r.latTop - 90) * ppd;
    for (const k of [-1, 0, 1]) ctx.drawImage(base, x0 + k * 360 * ppd, y0, 360 * ppd, 180 * ppd);
  }
  const n = tileCols(r.level);
  const tiles = await Promise.all(
    Array.from({ length: r.rows * r.cols }, async (_, i) => {
      const dr = Math.floor(i / r.cols);
      const dc = i % r.cols;
      const col = (((r.col0 + dc) % n) + n) % n;
      const img = await loadTile(tileUrl(l, r.level, r.row0 + dr, col));
      return { img, dr, dc };
    }),
  );
  if (!isCurrent()) return null;
  let ok = 0;
  for (const t of tiles)
    if (t.img) {
      ctx.drawImage(t.img, t.dc * TILE_PX, t.dr * TILE_PX, TILE_PX, TILE_PX);
      ok++;
    }
  return ok || base ? out : null;
}
