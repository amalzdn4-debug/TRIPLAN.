"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Icon } from "@/components/ui/Icon";
import { SafeImage } from "@/components/media/SafeImage";
import { createGlobeRenderer, type GlobeRenderer } from "@/lib/globe-gl";
import { DIST, MAX_LAT, clamp, dragDegreesPerPixel, easeInOutCubic, labelBox, lngDelta, markerTiers, overlaps, project, wrapLng, zoomTier, type Box, type GlobeView } from "@/lib/globe-math";
import { GLOBE_TEXTURE } from "@/config/globe";

export interface GlobeDestination {
  slug: string;
  city: string;
  country: string;
  lat: number;
  lng: number;
  summary: string;
  popularity: number;
  featured: boolean;
  image: { url: string; alt: string; fallbacks?: string[] } | null;
}

const START: GlobeView = { lat: 30, lng: 12, dist: DIST.global };
/** Same breakpoint as the CSS: on phones the preview card is a sheet at the bottom of the globe. */
const isPhone = () => typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches;

/**
 * Interactive 3D globe over the existing destinations: drag to rotate, wheel/pinch to zoom, more pins
 * as you zoom in, and a preview card that links to each destination's existing page.
 */
export function GlobeExplorer({ destinations }: { destinations: GlobeDestination[] }) {
  const t = useTranslations("globe");
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pinRefs = useRef(new Map<string, HTMLButtonElement>());
  const cardRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<GlobeRenderer | null>(null);
  const view = useRef<GlobeView>({ ...START });
  const targetDist = useRef(START.dist);
  const velocity = useRef({ lng: 0, lat: 0 });
  const fly = useRef<{ from: GlobeView; to: GlobeView; start: number; ms: number } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ span: number; dist: number; midY: number } | null>(null);
  const auto = useRef(true);
  /** The idle rotation pauses while the pointer is on a pin, so it's easy to click. */
  const hoverPause = useRef(false);
  const reduced = useRef(false);
  const visibleRef = useRef(true);
  const raf = useRef(0);
  const size = useRef({ w: 1, h: 1 });
  const selectedRef = useRef<string | null>(null);
  const lastPinFocus = useRef<HTMLElement | null>(null);

  const [status, setStatus] = useState<"loading" | "ready" | "nogl">("loading");
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [tier, setTier] = useState<1 | 2 | 3>(1);

  const tiers = useMemo(() => markerTiers(destinations), [destinations]);
  /** Best-known first: they get their label when labels would overlap. */
  const ranked = useMemo(() => destinations.slice().sort((a, b) => (tiers.get(a) ?? 3) - (tiers.get(b) ?? 3) || b.popularity - a.popularity), [destinations, tiers]);
  const bySlug = useMemo(() => new Map(destinations.map((d) => [d.slug, d])), [destinations]);
  const shownCount = useMemo(() => destinations.filter((d) => (tiers.get(d) ?? 3) <= tier).length, [destinations, tiers, tier]);

  /* ───── per-frame update of pins and card (DOM transforms only; no React re-render) ───── */
  const placePins = useCallback(() => {
    const { w, h } = size.current;
    const v = view.current;
    const zt = zoomTier(v.dist);
    const labels = v.dist <= DIST.country + 0.25;
    const placed: Box[] = [];
    const tips: { x: number; y: number }[] = [];
    for (const d of ranked) {
      const el = pinRefs.current.get(d.slug);
      if (!el) continue;
      const p = project(d.lat, d.lng, v, w, h);
      const isSel = selectedRef.current === d.slug;
      const t = tiers.get(d) ?? 3;
      // Pins that would sit on top of a better-known one wait until you zoom in (so every pin can be clicked).
      const crowded = !isSel && tips.some((q) => Math.abs(q.x - p.x) < 18 && Math.abs(q.y - p.y) < 24);
      const show = p.visible && (t <= zt || isSel) && !crowded;
      if (show) tips.push({ x: p.x, y: p.y });
      if (!show) {
        if (!el.hidden) {
          el.hidden = true;
          el.tabIndex = -1;
        }
        continue;
      }
      el.hidden = false;
      el.tabIndex = 0;
      const s = 0.7 + 0.3 * p.facing;
      el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) scale(${s.toFixed(3)})`;
      el.style.opacity = String(Math.min(1, p.facing * 4));
      let label = false;
      if (labels && p.facing > 0.55) {
        const box = labelBox(p.x, p.y, d.city.length, t === 1 ? 30 : t === 2 ? 24 : 20);
        if (!placed.some((b) => overlaps(b, box))) {
          placed.push(box);
          label = true;
        }
      }
      el.classList.toggle("has-label", label);
    }
    const card = cardRef.current;
    const sel = selectedRef.current ? bySlug.get(selectedRef.current) : null;
    if (card && sel) {
      const p = project(sel.lat, sel.lng, v, w, h);
      if (!isPhone()) {
        const cw = card.offsetWidth || 320;
        const ch = card.offsetHeight || 380;
        const left = p.x + 28 + cw > w - 16 ? p.x - 28 - cw : p.x + 28;
        card.style.left = `${clamp(left, 16, w - cw - 72)}px`; // keep the zoom buttons uncovered
        card.style.top = `${clamp(p.y - ch / 2, 16, h - ch - 16)}px`;
      } else {
        card.style.left = "";
        card.style.top = "";
      }
    }
    if (zt !== tierRef.current) {
      tierRef.current = zt;
      setTier(zt);
    }
  }, [ranked, tiers, bySlug]);
  const tierRef = useRef<1 | 2 | 3>(1);

  const frame = useCallback(
    (now: number) => {
      raf.current = 0;
      const v = view.current;
      let moving = false;
      if (fly.current) {
        const f = fly.current;
        const k = Math.min(1, (now - f.start) / f.ms);
        const e = easeInOutCubic(k);
        v.lat = f.from.lat + (f.to.lat - f.from.lat) * e;
        v.lng = wrapLng(f.from.lng + lngDelta(f.from.lng, f.to.lng) * e);
        v.dist = f.from.dist + (f.to.dist - f.from.dist) * e;
        targetDist.current = v.dist;
        if (k >= 1) fly.current = null;
        moving = true;
      } else {
        const vel = velocity.current;
        if (!pointers.current.size && (Math.abs(vel.lng) > 0.002 || Math.abs(vel.lat) > 0.002)) {
          v.lng = wrapLng(v.lng + vel.lng);
          v.lat = clamp(v.lat + vel.lat, -MAX_LAT, MAX_LAT);
          vel.lng *= 0.92;
          vel.lat *= 0.92;
          moving = true;
        }
        const dz = targetDist.current - v.dist;
        if (Math.abs(dz) > 0.0005) {
          v.dist += dz * 0.18;
          moving = true;
        }
        if (auto.current && !reduced.current && !selectedRef.current && !hoverPause.current) {
          v.lng = wrapLng(v.lng + 0.035);
          moving = true;
        }
      }
      rendererRef.current?.draw(v);
      placePins();
      if (moving && visibleRef.current) raf.current = requestAnimationFrame(frame);
    },
    [placePins],
  );
  const kick = useCallback(() => {
    if (!raf.current && visibleRef.current) raf.current = requestAnimationFrame(frame);
  }, [frame]);

  /* ───── set-up ───── */
  useEffect(() => {
    const canvas = canvasRef.current!;
    const stage = stageRef.current!;
    reduced.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const r = createGlobeRenderer(canvas, GLOBE_TEXTURE.src, () => setStatus("ready"), () => setStatus("ready"));
    if (!r) {
      setStatus("nogl");
      return;
    }
    rendererRef.current = r;
    const resize = () => {
      const b = stage.getBoundingClientRect();
      size.current = { w: b.width, h: b.height };
      r.resize(b.width, b.height, Math.min(window.devicePixelRatio || 1, 2));
      placePins();
      kick();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);
    const io = new IntersectionObserver(([e]) => {
      visibleRef.current = e.isIntersecting;
      if (e.isIntersecting) kick();
    });
    io.observe(stage);
    const onVis = () => {
      visibleRef.current = document.visibilityState === "visible";
      if (visibleRef.current) kick();
    };
    document.addEventListener("visibilitychange", onVis);
    kick();
    return () => {
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      if (raf.current) cancelAnimationFrame(raf.current);
      r.dispose();
      rendererRef.current = null;
    };
  }, [kick, placePins]);

  /* ───── interaction ───── */
  const stopAuto = () => {
    auto.current = false;
    fly.current = null;
  };
  const zoomBy = useCallback(
    (factor: number) => {
      stopAuto();
      targetDist.current = clamp(targetDist.current * factor, DIST.min, DIST.max);
      kick();
    },
    [kick],
  );
  const flyTo = useCallback(
    (to: Partial<GlobeView>) => {
      const from = { ...view.current };
      const dest = { lat: clamp(to.lat ?? from.lat, -MAX_LAT, MAX_LAT), lng: to.lng ?? from.lng, dist: clamp(to.dist ?? from.dist, DIST.min, DIST.max) };
      velocity.current = { lng: 0, lat: 0 };
      if (reduced.current) {
        Object.assign(view.current, dest);
        targetDist.current = dest.dist;
        fly.current = null;
      } else {
        fly.current = { from, to: dest, start: performance.now(), ms: 1100 };
      }
      kick();
    },
    [kick],
  );

  const select = useCallback(
    (slug: string, fromKeyboard = false) => {
      const d = bySlug.get(slug);
      if (!d) return;
      auto.current = false;
      lastPinFocus.current = pinRefs.current.get(slug) ?? null;
      selectedRef.current = slug;
      setSelected(slug);
      const dist = Math.min(view.current.dist, DIST.country + 0.35);
      // On phones the card covers the lower part of the globe: put the destination in the upper part.
      const shift = isPhone() ? dragDegreesPerPixel(dist, size.current.h) * size.current.h * 0.22 : 0;
      flyTo({ lat: d.lat - shift, lng: d.lng, dist });
      setTimeout(() => {
        // Phones: bring the whole card into view (above the bottom menu bar).
        if (isPhone()) cardRef.current?.scrollIntoView({ block: "nearest", behavior: reduced.current ? "auto" : "smooth" });
        if (fromKeyboard) cardRef.current?.focus({ preventScroll: isPhone() });
      }, 60);
    },
    [bySlug, flyTo],
  );
  const close = useCallback(() => {
    selectedRef.current = null;
    setSelected(null);
    lastPinFocus.current?.focus?.();
    kick();
  }, [kick]);

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest(".globe-pin, .globe-card, .globe-controls")) return;
    stopAuto();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { span: Math.hypot(a.x - b.x, a.y - b.y), dist: targetDist.current, midY: (a.y + b.y) / 2 };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, cur);
    const k = dragDegreesPerPixel(view.current.dist, size.current.h);
    if (pointers.current.size === 1) {
      const dLng = -(cur.x - prev.x) * k;
      const dLat = (cur.y - prev.y) * k;
      view.current.lng = wrapLng(view.current.lng + dLng);
      view.current.lat = clamp(view.current.lat + dLat, -MAX_LAT, MAX_LAT);
      velocity.current = { lng: dLng * 0.9, lat: dLat * 0.9 };
    } else if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const span = Math.hypot(a.x - b.x, a.y - b.y);
      targetDist.current = clamp(pinch.current.dist * (pinch.current.span / Math.max(20, span)), DIST.min, DIST.max);
      const midY = (a.y + b.y) / 2;
      view.current.lat = clamp(view.current.lat + (midY - pinch.current.midY) * k, -MAX_LAT, MAX_LAT);
      pinch.current.midY = midY;
    }
    kick();
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (reduced.current) velocity.current = { lng: 0, lat: 0 };
    kick();
  };

  // Wheel zoom (non-passive so the page doesn't scroll while zooming; at the zoom limits the page scrolls normally).
  useEffect(() => {
    const stage = stageRef.current!;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest(".globe-card")) return;
      const out = e.deltaY > 0;
      if ((out && targetDist.current >= DIST.max - 0.001) || (!out && targetDist.current <= DIST.min + 0.001)) return;
      e.preventDefault();
      stopAuto();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      targetDist.current = clamp(targetDist.current * Math.exp(clamp(delta, -120, 120) * 0.0012), DIST.min, DIST.max);
      kick();
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [kick]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest(".globe-card, .globe-search") || (e.target as HTMLElement).classList.contains("globe-pin")) {
      if (e.key === "Escape" && selectedRef.current) close();
      return;
    }
    const step = 10 * (view.current.dist / DIST.global);
    const keys: Record<string, () => void> = {
      ArrowLeft: () => flyTo({ lng: view.current.lng - step }),
      ArrowRight: () => flyTo({ lng: view.current.lng + step }),
      ArrowUp: () => flyTo({ lat: view.current.lat + step }),
      ArrowDown: () => flyTo({ lat: view.current.lat - step }),
      "+": () => zoomBy(0.8),
      "=": () => zoomBy(0.8),
      "-": () => zoomBy(1.25),
      "0": () => flyTo(START),
      Escape: () => selectedRef.current && close(),
    };
    const fn = keys[e.key];
    if (fn) {
      e.preventDefault();
      stopAuto();
      fn();
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selectedRef.current) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const runSearch = (value: string) => {
    const q = value.trim().toLocaleLowerCase();
    if (!q) return;
    const hit =
      destinations.find((d) => `${d.city}, ${d.country}`.toLocaleLowerCase() === q) ??
      destinations.find((d) => d.city.toLocaleLowerCase() === q) ??
      destinations.find((d) => d.city.toLocaleLowerCase().startsWith(q));
    if (hit) select(hit.slug, true);
  };

  const sel = selected ? bySlug.get(selected) : null;
  return (
    <div className="globe">
      <form
        className="globe-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(query);
        }}
      >
        <Icon name="search" />
        <label htmlFor="globe-search" className="visually-hidden">{t("search")}</label>
        <input
          id="globe-search"
          list="globe-destinations"
          placeholder={t("searchPlaceholder")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (destinations.some((d) => `${d.city}, ${d.country}` === e.target.value)) runSearch(e.target.value);
          }}
          autoComplete="off"
        />
        <datalist id="globe-destinations">
          {destinations.map((d) => <option key={d.slug} value={`${d.city}, ${d.country}`} />)}
        </datalist>
        <button type="submit" className="globe-search__go" aria-label={t("go")}><Icon name="arrowRight" className="flip-rtl" /></button>
      </form>

      <div
        ref={stageRef}
        className={`globe-stage ${status === "ready" ? "is-ready" : ""} ${status === "nogl" ? "is-nogl" : ""}`}
        role="region"
        aria-roledescription={t("roleDescription")}
        aria-label={t("label")}
        aria-describedby="globe-help"
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <div className="globe-halo" aria-hidden />
        <canvas ref={canvasRef} className="globe-canvas" aria-hidden />
        {status === "nogl" ? <p className="globe-nogl">{t("noWebgl")}</p> : null}
        <div className="globe-pins">
          {destinations.map((d) => (
            <button
              key={d.slug}
              ref={(el) => {
                if (el) pinRefs.current.set(d.slug, el);
                else pinRefs.current.delete(d.slug);
              }}
              type="button"
              hidden
              tabIndex={-1}
              data-slug={d.slug}
              className={`globe-pin globe-pin--t${tiers.get(d) ?? 3} ${selected === d.slug ? "is-selected" : ""}`}
              aria-label={t("pinLabel", { city: d.city, country: d.country })}
              aria-pressed={selected === d.slug}
              onClick={(e) => select(d.slug, e.detail === 0)}
              onPointerEnter={() => {
                hoverPause.current = true;
              }}
              onPointerLeave={() => {
                hoverPause.current = false;
                kick();
              }}
            >
              <svg className="globe-pin__icon" viewBox="0 0 24 32" aria-hidden>
                <defs>
                  <linearGradient id={`g-${d.slug}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#E2CB97" />
                    <stop offset="1" stopColor="#A8884C" />
                  </linearGradient>
                </defs>
                <path d="M12 31c-1-3.4-10-11.6-10-19A10 10 0 0 1 22 12c0 7.4-9 15.6-10 19Z" fill={`url(#g-${d.slug})`} stroke="#0C2039" strokeOpacity=".35" />
                <circle cx="12" cy="12" r="3.6" fill="#0C2039" />
              </svg>
              <span className="globe-pin__label">{d.city}</span>
            </button>
          ))}
        </div>

        {sel ? (
          <div ref={cardRef} className="globe-card" role="dialog" aria-modal="false" aria-labelledby="globe-card-title" tabIndex={-1}>
            <div className="globe-card__photo">
              <SafeImage src={sel.image?.url} alt={sel.image?.alt ?? sel.city} slot="card" title={sel.city} subtitle={sel.country} fallbacks={sel.image?.fallbacks} sizes="320px" />
            </div>
            <button type="button" className="globe-card__close" aria-label={t("close")} onClick={close}><Icon name="close" /></button>
            <div className="globe-card__body">
              <h3 id="globe-card-title">{sel.city}</h3>
              <p className="globe-card__country"><Icon name="pin" className="inline-icon" /> {sel.country}</p>
              {sel.summary ? <p className="globe-card__summary">{sel.summary}</p> : null}
              <Link href={`/destinations/${sel.slug}`} className="btn btn--gold btn--sm">
                {t("explore")} <Icon name="arrowRight" className="flip-rtl" />
              </Link>
            </div>
          </div>
        ) : null}

        <div className="globe-controls" role="group" aria-label={t("controls")}>
          <button type="button" className="globe-ctl" aria-label={t("zoomIn")} onClick={() => zoomBy(0.75)}><Icon name="plus" /></button>
          <button type="button" className="globe-ctl" aria-label={t("zoomOut")} onClick={() => zoomBy(1.33)}><Icon name="minus" /></button>
          <button type="button" className="globe-ctl" aria-label={t("reset")} onClick={() => { stopAuto(); flyTo(START); }}><Icon name="globe" /></button>
        </div>
        <p id="globe-help" className="globe-help">{t("help")}</p>
        <p className="globe-status" role="status" aria-live="polite">{status === "ready" ? (shownCount >= destinations.length ? t("showingAll", { total: destinations.length }) : t("showing", { n: shownCount, total: destinations.length })) : ""}</p>
        <p className="globe-credit">
          <a href={GLOBE_TEXTURE.creditUrl} target="_blank" rel="noopener noreferrer">{GLOBE_TEXTURE.credit}</a>
        </p>
      </div>
    </div>
  );
}
