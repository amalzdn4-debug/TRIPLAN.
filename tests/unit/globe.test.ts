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
