/**
 * Globe maths (pure, unit-tested). Unit sphere; the camera looks down −z from (0, 0, distance).
 * The view is described by the latitude/longitude at the centre of the screen and the camera distance.
 */
export interface GlobeView {
  lat: number; // centre latitude (degrees)
  lng: number; // centre longitude (degrees)
  dist: number; // camera distance from the globe's centre (radius = 1)
  /** Horizontal offset of the globe's centre, as a fraction of half the width (0 = centred). */
  shift?: number;
}

export const DIST = { min: 1.12, max: 4.0, global: 4.0, continent: 2.6, country: 1.8 } as const;
export const FOV_DEG = 30;
export const MAX_LAT = 75;
const RAD = Math.PI / 180;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const wrapLng = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;

/** Point on the unit sphere; (0°, 0°) faces the camera when the view is centred there. */
export function toVec(lat: number, lng: number): [number, number, number] {
  const la = lat * RAD;
  const lo = lng * RAD;
  return [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
}

/** Rotates a world point into camera space for the given view (centre point → +z). */
export function rotate(p: [number, number, number], view: Pick<GlobeView, "lat" | "lng">): [number, number, number] {
  const a = -view.lng * RAD;
  const x1 = p[0] * Math.cos(a) + p[2] * Math.sin(a);
  const z1 = -p[0] * Math.sin(a) + p[2] * Math.cos(a);
  const b = view.lat * RAD;
  const y2 = p[1] * Math.cos(b) - z1 * Math.sin(b);
  const z2 = p[1] * Math.sin(b) + z1 * Math.cos(b);
  return [x1, y2, z2];
}

/** The same rotation as a column-major 4×4 matrix (for the WebGL shader). */
export function modelMatrix(view: Pick<GlobeView, "lat" | "lng">): Float32Array {
  const a = -view.lng * RAD;
  const b = view.lat * RAD;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
  // R = Rx(b) · Ry(a)
  return new Float32Array([
    ca, sa * sb, -sa * cb, 0,
    0, cb, sb, 0,
    sa, -ca * sb, ca * cb, 0,
    0, 0, 0, 1,
  ]);
}

export function perspective(fovDeg: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan((fovDeg * RAD) / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

export interface Projected {
  x: number; // CSS pixels from the left
  y: number; // CSS pixels from the top
  visible: boolean; // on the side facing the camera
  facing: number; // 0 at the horizon … 1 facing the camera (for fading near the edge)
}

/** Screen position of a lat/lng for a view and a canvas size (CSS pixels). */
export function project(lat: number, lng: number, view: GlobeView, width: number, height: number): Projected {
  const [x, y, z] = rotate(toVec(lat, lng), view);
  const d = view.dist;
  // Visible when the point is in front of the tangent plane seen from the camera: z > 1/d.
  const horizon = 1 / d;
  const visible = z > horizon + 0.02;
  const depth = d - z;
  const f = 1 / Math.tan((FOV_DEG * RAD) / 2);
  const scale = (f * height) / 2;
  return {
    x: width / 2 + ((view.shift ?? 0) * width) / 2 + (x / depth) * scale,
    y: height / 2 - (y / depth) * scale,
    visible,
    facing: clamp((z - horizon) / (1 - horizon), 0, 1),
  };
}

/** How much detail a zoom level shows: 1 = world, 2 = continent, 3 = country and closer. */
export function zoomTier(dist: number): 1 | 2 | 3 {
  return dist > DIST.continent + 0.35 ? 1 : dist > DIST.country + 0.2 ? 2 : 3;
}

/** Marker tiers by popularity rank: the best-known first, the rest as you zoom in. */
export function markerTiers<T extends { popularity: number; featured?: boolean }>(items: T[]): Map<T, 1 | 2 | 3> {
  const ranked = items.slice().sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)) || b.popularity - a.popularity);
  return new Map(ranked.map((d, i) => [d, i < 30 ? 1 : i < 120 ? 2 : 3] as const));
}

/** Shortest way round in longitude (so flying from 170° to −170° goes 20°, not 340°). */
export function lngDelta(from: number, to: number): number {
  return wrapLng(to - from);
}

export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Degrees of rotation per dragged pixel: slower when zoomed in, so the ground follows the finger. */
export function dragDegreesPerPixel(dist: number, height: number): number {
  const visibleArc = 2 * Math.atan(Math.tan((FOV_DEG * RAD) / 2) * (dist - 1)) / RAD; // ≈ degrees across the view
  return clamp(visibleArc / Math.max(200, height), 0.01, 0.5);
}

/** A box (CSS pixels) used to keep pin labels from overlapping. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const overlaps = (a: Box, b: Box, pad = 4) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

/** Approximate label box above a pin's tip (name pill). */
export function labelBox(x: number, y: number, chars: number, pinHeight: number): Box {
  const w = Math.min(220, 20 + chars * 7);
  return { x: x - w / 2, y: y - pinHeight - 28, w, h: 22 };
}

/* ───── NASA GIBS tiles (EPSG:4326, 512 px tiles, level 0 = 0.5625°/px, so a tile spans 288°/2^level) ───── */

export const TILE_PX = 512;
export const tileDeg = (level: number) => 288 / 2 ** level;
export const tileCols = (level: number) => Math.ceil(360 / tileDeg(level));
export const tileRows = (level: number) => Math.ceil(180 / tileDeg(level));

/** Approximate width of the visible ground across the screen, in degrees. */
export function visibleSpanDeg(dist: number, width: number, height: number): number {
  // Vertical: the view's half-height at the surface, as an arc; never more than the visible cap.
  const cap = (2 * Math.acos(1 / Math.max(1.0001, dist))) / RAD;
  const vertical = Math.min(cap, (2 * Math.atan(Math.tan((FOV_DEG * RAD) / 2) * (dist - 1))) / RAD);
  return Math.min(360, (vertical * Math.max(width, height)) / Math.max(1, height));
}

export interface TileRegion {
  level: number;
  col0: number; // first column (may be negative before wrapping)
  row0: number;
  cols: number;
  rows: number;
  lng0: number; // west edge (degrees, may be < −180 near the date line)
  latTop: number; // north edge
  spanLng: number;
  spanLat: number;
}

/**
 * A block of n×n detail tiles covering what's on screen, at the finest level whose block still covers
 * the visible ground. The block is centred on the middle of the screen (the globe itself may sit to the
 * right of it). `coarser` gives a wider block a few levels down, drawn underneath so the sharp block's
 * edges blend into medium detail instead of the whole-Earth image. Null at world view.
 */
export function regionFor(
  view: Pick<GlobeView, "lat" | "lng" | "dist" | "shift">,
  width: number,
  height: number,
  maxLevel = 7,
  baseLevel = 2,
  n = 3,
  coarser = 0,
): TileRegion | null {
  const spanX = visibleSpanDeg(view.dist, width, height);
  const degPerPx = spanX / Math.max(1, Math.max(width, height));
  let level = Math.floor(Math.log2((288 * n) / Math.max(spanX * 1.15, 1e-6)));
  level = Math.min(maxLevel, level) - coarser;
  if (level <= baseLevel) return null;
  const T = tileDeg(level);
  // The screen's centre is west of the globe's centre when the globe is shifted right.
  const lngC = wrapLng(view.lng - (((view.shift ?? 0) * width) / 2) * degPerPx / Math.max(0.2, Math.cos((view.lat * Math.PI) / 180)));
  const col = Math.floor((lngC + 180) / T);
  const row = clamp(Math.floor((90 - view.lat) / T), 0, tileRows(level) - 1);
  const col0 = col - Math.floor((n - 1) / 2);
  const row0 = clamp(row - Math.floor((n - 1) / 2), 0, Math.max(0, tileRows(level) - n));
  return { level, col0, row0, cols: n, rows: n, lng0: -180 + col0 * T, latTop: 90 - row0 * T, spanLng: n * T, spanLat: n * T };
}

export const regionKey = (r: TileRegion | null) => (r ? `${r.level}/${r.row0}/${(((r.col0 % tileCols(r.level)) + tileCols(r.level)) % tileCols(r.level))}` : "none");

/** Where each region of the Explore filters sits on the globe. */
export const REGION_VIEWS: Record<string, { lat: number; lng: number; dist: number }> = {
  europe: { lat: 50, lng: 12, dist: 2.2 },
  mena: { lat: 27, lng: 28, dist: 2.4 },
  asia: { lat: 28, lng: 100, dist: 2.9 },
  north_america: { lat: 40, lng: -98, dist: 2.7 },
  south_america: { lat: -18, lng: -60, dist: 2.7 },
  africa: { lat: 2, lng: 20, dist: 2.7 },
  oceania: { lat: -22, lng: 145, dist: 2.6 },
};
