import { describe, it, expect } from "vitest";
import { project, rotate, toVec, modelMatrix, zoomTier, markerTiers, lngDelta, wrapLng, DIST, dragDegreesPerPixel } from "@/lib/globe-math";

const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

describe("globe maths", () => {
  it("the view's centre point is in the middle of the screen, facing the camera", () => {
    const p = project(41.9, 12.5, { lat: 41.9, lng: 12.5, dist: 3 }, 800, 600);
    expect(close(p.x, 400) && close(p.y, 300)).toBe(true);
    expect(p.visible).toBe(true);
    expect(close(p.facing, 1)).toBe(true);
  });
  it("the far side of the Earth is hidden (Rome visible, Auckland not)", () => {
    const v = { lat: 41.9, lng: 12.5, dist: 3.4 };
    expect(project(48.86, 2.35, v, 800, 600).visible).toBe(true);
    expect(project(-36.85, 174.76, v, 800, 600).visible).toBe(false);
  });
  it("north is up and east is right", () => {
    const v = { lat: 0, lng: 0, dist: 3 };
    expect(project(20, 0, v, 800, 600).y).toBeLessThan(300);
    expect(project(0, 20, v, 800, 600).x).toBeGreaterThan(400);
  });
  it("the WebGL matrix rotates exactly like the marker maths (pins sit on their places)", () => {
    const view = { lat: 33, lng: -71 };
    const m = modelMatrix(view);
    for (const [la, lo] of [[41.9, 12.5], [-33.9, 18.4], [35.7, 139.7], [64.1, -21.9]]) {
      const v = toVec(la, lo);
      const r = rotate(v, view);
      const mx = [m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]];
      expect(r.every((c, i) => close(c, mx[i]))).toBe(true);
    }
  });
  it("zooming in reveals more detail: world → continent → country", () => {
    expect([zoomTier(DIST.max), zoomTier(DIST.global), zoomTier(DIST.continent), zoomTier(DIST.country), zoomTier(DIST.min)]).toEqual([1, 1, 2, 3, 3]);
  });
  it("marker tiers: 30 best-known on the world view, 120 by continent, the rest closer", () => {
    const items = Array.from({ length: 351 }, (_, i) => ({ popularity: 1000 - i, featured: i === 350 }));
    const t = markerTiers(items);
    const count = (n: number) => [...t.values()].filter((x) => x === n).length;
    expect([count(1), count(2), count(3)]).toEqual([30, 90, 231]);
    expect(t.get(items[350])).toBe(1); // featured goes first
  });
  it("flies the short way round and wraps longitudes", () => {
    expect(lngDelta(170, -170)).toBe(20);
    expect(lngDelta(-170, 170)).toBe(-20);
    expect(wrapLng(190)).toBe(-170);
  });
  it("drags slower when zoomed in", () => {
    expect(dragDegreesPerPixel(DIST.min, 600)).toBeLessThan(dragDegreesPerPixel(DIST.max, 600));
  });
});

import { regionFor, tileDeg, tileCols, tileRows, regionKey, REGION_VIEWS } from "@/lib/globe-math";
describe("NASA tile level of detail", () => {
  it("tile grid matches GIBS EPSG:4326 (288°/2^level, 512 px)", () => {
    expect([tileDeg(2), tileCols(2), tileRows(2)]).toEqual([72, 5, 3]);
    expect([tileDeg(7), tileCols(7), tileRows(7)]).toEqual([2.25, 160, 80]);
  });
  it("world view uses the base image only; zooming in picks finer levels", () => {
    expect(regionFor({ lat: 0, lng: 0, dist: 4 }, 1400, 860)).toBeNull();
    const mid = regionFor({ lat: 45, lng: 10, dist: 2.2 }, 1400, 860)!;
    const close = regionFor({ lat: 45, lng: 10, dist: 1.2 }, 1400, 860)!;
    expect(mid.level).toBeGreaterThanOrEqual(3);
    expect(close.level).toBeGreaterThan(mid.level);
    expect(close.level).toBeLessThanOrEqual(7);
  });
  it("the 3×3 block contains the view centre and covers the visible ground", () => {
    for (const v of [{ lat: 41.9, lng: 12.5, dist: 1.6 }, { lat: -33.9, lng: 18.4, dist: 2 }, { lat: 64, lng: -21, dist: 1.3 }]) {
      const r = regionFor(v, 1200, 800)!;
      const dl = (((v.lng - r.lng0) % 360) + 360) % 360;
      expect(dl).toBeGreaterThanOrEqual(0);
      expect(dl).toBeLessThan(r.spanLng);
      expect(v.lat).toBeLessThanOrEqual(r.latTop);
      expect(v.lat).toBeGreaterThan(r.latTop - r.spanLat);
    }
  });
  it("wraps across the date line", () => {
    const r = regionFor({ lat: -17, lng: 179.9, dist: 1.5 }, 1200, 800)!;
    expect(r.lng0 + r.spanLng).toBeGreaterThan(180);
    expect(regionKey(r)).toMatch(/^\d+\/\d+\/\d+$/);
  });
  it("every Explore region has a place on the globe", () => {
    expect(Object.keys(REGION_VIEWS).sort()).toEqual(["africa", "asia", "europe", "mena", "north_america", "oceania", "south_america"]);
  });
});
describe("progressive detail blocks", () => {
  const contains = (r: NonNullable<ReturnType<typeof regionFor>>, lat: number, lng: number) => {
    const dl = (((lng - r.lng0) % 360) + 360) % 360;
    return dl < r.spanLng && lat <= r.latTop && lat > r.latTop - r.spanLat;
  };
  it("with the globe shifted right, the block is centred on the screen's middle (west of the globe's centre)", () => {
    const v = { lat: 42, lng: 12.5, dist: 1.5, shift: 0.3 };
    const centred = regionFor({ ...v, shift: 0 }, 1440, 828, 7, 2, 4)!;
    const shifted = regionFor(v, 1440, 828, 7, 2, 4)!;
    expect(shifted.lng0).toBeLessThanOrEqual(centred.lng0);
    expect(contains(shifted, v.lat, v.lng)).toBe(true);
  });
  it("the medium block is two levels coarser and contains the sharp one", () => {
    const v = { lat: 42, lng: 12.5, dist: 1.3, shift: 0.3 };
    const fine = regionFor(v, 1440, 828, 7, 2, 4)!;
    const medium = regionFor(v, 1440, 828, 7, 2, 4, 2)!;
    expect(medium.level).toBe(fine.level - 2);
    expect(medium.spanLng).toBe(fine.spanLng * 4);
    for (const [la, lo] of [[fine.latTop - 0.01, fine.lng0 + 0.01], [fine.latTop - fine.spanLat + 0.01, fine.lng0 + fine.spanLng - 0.01]]) expect(contains(medium, la, lo)).toBe(true);
  });
});
