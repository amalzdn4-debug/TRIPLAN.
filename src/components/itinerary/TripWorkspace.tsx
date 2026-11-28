"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Icon } from "@/components/ui/Icon";
import { formatDate, formatDistance, formatDuration, formatMoney, formatTime } from "@/lib/format";
import { chooseMode, estimateLeg, googleMapsPlaceUrl, googleMapsRouteLinks, haversineMeters, routePoints } from "@/lib/geo";
import { scheduleDay } from "@/lib/itinerary/engine";
import type { PlannedStop } from "@/lib/itinerary/types";
import { restaurantSearchUrl, type OutboundLink } from "@/lib/links";
import { OutboundLinks, PartnerDisclosure } from "@/components/ui/OutboundLinks";
import type { DayView, StayArea, StopView, TripPlanning, TripView } from "@/lib/trips";
import { AccommodationPanel, JourneyDetails, MODE_ICON as JOURNEY_ICON, RouteSummary, SplitSuggestionCard } from "./PlanPanels";
import { LogisticsBody, ROLE_ICON, useLogisticsLabel } from "./LogisticsStop";
import { TravelPanel } from "./TravelPanel";
import { AdmissionInfo } from "@/components/ui/AdmissionInfo";
import { WhyThisPlan } from "./WhyThisPlan";
import { BudgetPanel } from "./BudgetPanel";
import { ExportLinks } from "./ExportLinks";
import type { BudgetData } from "@/lib/expenses";
import type { MapStop } from "@/components/map/TripMap";
import {
  addCustomStopAction,
  addPlaceStopAction,
  deleteTripAction,
  duplicateTripAction,
  moveStopAction,
  regenerateDayAction,
  regenerateTripAction,
  removeStopAction,
  acceptSplitAction,
  declineSplitAction,
  resetSplitAction,
  setAccommodationAction,
  setStayAction,
  setLogisticsAction,
  liveDayRoutesAction,
  setSuggestNearbyAction,
  reorderStopsAction,
  replaceStopAction,
  toggleLockAction,
  updateStopAction,
  updateTripMetaAction,
} from "@/actions/trips";

const TripMap = dynamic(() => import("@/components/map/TripMap").then((m) => m.TripMap), { ssr: false, loading: () => <div className="map-fallback" /> });
const LocationPicker = dynamic(() => import("@/components/map/LocationPicker").then((m) => m.LocationPicker), { ssr: false });

export interface CandidateOption {
  id: string;
  destinationId: string;
  name: string;
  kind: string;
  neighborhood: string | null;
  verification: string;
}

const MODE_ICON = { walking: "walk", transit: "bus", driving: "car", cycling: "bike" } as const;
const DURATIONS = [15, 30, 45, 60, 75, 90, 120, 150, 180, 240, 300];

export function TripWorkspace({
  initialTrip,
  initialPlanning,
  candidates,
  center,
  externalLinks,
  timeFormat,
  units,
  googleTimes = false,
  budget = null,
}: {
  initialTrip: TripView;
  initialPlanning: TripPlanning;
  candidates: CandidateOption[];
  center: { lat: number; lng: number };
  externalLinks: OutboundLink[];
  timeFormat: "auto" | "12h" | "24h";
  units: "metric" | "imperial";
  /** Google Maps Routes is configured: offer "Show Google Maps times" (live, never stored). */
  googleTimes?: boolean;
  /** Budget tracker data (the owner's own budget, costs and people). */
  budget?: BudgetData | null;
}) {
  const t = useTranslations("itinerary");
  const locale = useLocale();
  const logisticsLabel = useLogisticsLabel();
  const atStay = (s: StopView) => Boolean(s.logistics && s.kind === "accommodation");
  const [trip, setTrip] = useState(initialTrip);
  const [planning, setPlanning] = useState(initialPlanning);
  const [area, setArea] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [dayIdx, setDayIdx] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [showMap, setShowMap] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [dragId, setDragId] = useState<string | null>(null);
  /** Live Google Maps legs for the open day: kept in memory only, dropped on any change. */
  const [live, setLive] = useState<{ dayId: string; sig: string; legs: Record<string, { minutes: number; meters: number | null }> } | null>(null);
  const [liveNote, setLiveNote] = useState<"limit" | "unavailable" | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [overId, setOverId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState(trip.title);
  const listRef = useRef<HTMLDivElement>(null);
  const day: DayView | undefined = trip.days[Math.min(dayIdx, trip.days.length - 1)];
  const prefs = trip.preferences;
  const daySig = day ? day.stops.map((s) => `${s.id}:${s.durationMin}`).join("|") : "";
  const liveLegs = live && day && live.dayId === day.id && live.sig === daySig ? live.legs : null;
  /** Start times recomputed with the live legs — shown in the list only, never on the map. */
  const liveTimes = useMemo(() => {
    if (!liveLegs || !day) return null;
    const planned: PlannedStop[] = day.stops.map((s) => ({
      kind: s.kind, mealType: s.mealType, title: s.title, lat: s.lat, lng: s.lng, durationMin: s.durationMin, locked: s.locked,
      travelMode: s.travelMode, travelMinutes: liveLegs[s.id]?.minutes ?? s.travelMinutes, travelMeters: liveLegs[s.id]?.meters ?? s.travelMeters,
      travelSource: liveLegs[s.id] ? "provider" : s.travelSource, details: s.logistics ? { ...s.logistics, ...(s.intercity ? { intercity: s.intercity } : {}) } : s.intercity ? { intercity: s.intercity } : null,
    }));
    const sch = scheduleDay(planned, day.startTime, trip.preferences.transport);
    return new Map(day.stops.map((s, i) => [s.id, sch[i].startTime ?? s.startTime]));
  }, [liveLegs, day, trip.preferences.transport]);
  const shownTime = (s: StopView) => liveTimes?.get(s.id) ?? s.startTime;
  async function loadLive() {
    if (!day) return;
    setLiveLoading(true);
    setLiveNote(null);
    try {
      const res = await liveDayRoutesAction(trip.id, day.id);
      if (res.status === "ok") setLive({ dayId: day.id, sig: daySig, legs: Object.fromEntries(res.legs.map((l) => [l.stopId, { minutes: l.minutes, meters: l.meters }])) });
      else setLiveNote(res.status === "limit" ? "limit" : "unavailable");
    } catch {
      setLiveNote("unavailable");
    } finally {
      setLiveLoading(false);
    }
  }
  const segments = (prefs?.segments?.length ?? 0) > 1 ? prefs.segments! : null;
  const segmentOf = (d: DayView | undefined) => segments?.find((x) => x.destinationId === d?.destinationId) ?? null;
  // The booked accommodation is in the main destination: it starts and ends the days spent there.
  const onBaseDay = !day || !segments || (day.destinationId === trip.destinationId && day.kind !== "day_trip");
  const savedHome = prefs?.accommodation?.status === "booked" && prefs?.accommodation?.lat != null && prefs?.accommodation?.lng != null ? { lat: Number(prefs.accommodation.lat), lng: Number(prefs.accommodation.lng), label: prefs.accommodation.name || t("accommodation") } : null;
  const stayStop = day?.stops.find((s) => s.logistics && s.kind === "accommodation" && s.lat != null && s.lng != null && s.logistics.booked);
  const home = stayStop ? { lat: stayStop.lat!, lng: stayStop.lng!, label: stayStop.title || t("accommodation") } : onBaseDay ? savedHome : null;
  const hasLogistics = Boolean(day?.stops.some((s) => s.logistics));
  const daySeg = segmentOf(day);
  const dayCenter = daySeg ? { lat: daySeg.lat, lng: daySeg.lng } : center;
  const dayPlaceName = daySeg?.name ?? trip.destinationName;

  // Clear planner drafts once a trip exists.
  useEffect(() => {
    try {
      sessionStorage.removeItem("triplan:draft:fast");
      sessionStorage.removeItem("triplan:draft:detailed");
    } catch {
      /* noop */
    }
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const run = useCallback(
    (fn: () => Promise<TripView | null | { trip: TripView | null; replaced?: boolean; planning?: TripPlanning | null }>, success?: string) => {
      start(async () => {
        try {
          const res = await fn();
          const next = res && "trip" in res ? res.trip : res;
          if (res && "replaced" in res && res.replaced === false) setToast(t("noAlternative"));
          else if (success) setToast(success);
          if (res && "planning" in res && res.planning) setPlanning(res.planning);
          if (next) setTrip(next as TripView);
        } catch {
          setToast(t("actionFailed"));
        }
      });
    },
    [t],
  );

  // Numbering of located stops (same numbers on list & map).
  const numbering = useMemo(() => {
    const m = new Map<string, number>();
    let n = 0;
    for (const s of day?.stops ?? []) if (s.lat != null && s.lng != null && !atStay(s)) m.set(s.id, ++n);
    return m;
  }, [day]);

  const mapStops: MapStop[] = useMemo(
    () =>
      (day?.stops ?? [])
        .filter((s) => s.lat != null && s.lng != null && !atStay(s))
        .map((s) => ({ id: s.id, n: numbering.get(s.id)!, lat: s.lat!, lng: s.lng!, title: stopLabel(s), kind: s.kind, time: s.startTime ? formatTime(s.startTime, locale, timeFormat) : null })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [day, numbering, locale, timeFormat],
  );

  function stopLabel(s: StopView): string {
    if (s.logistics) return logisticsLabel(s, day?.stops ?? [], timeFormat);
    if ((s.kind === "meal" || s.kind === "break") && s.mealType && !s.placeId) return s.title ? t("mealNear", { meal: t(`meals.${s.mealType}`), place: s.title }) : t(`meals.${s.mealType}`);
    if (s.kind === "meal" && s.mealType) return `${t(`meals.${s.mealType}`)} · ${s.title}`;
    if (s.kind === "break" && !s.mealType) return s.title ? t("freeTimeNear", { place: s.title }) : t("freeTime");
    if (s.kind === "transport" && s.intercity) return t("journeyTo", { place: s.intercity.to });
    return s.title;
  }

  const selectStop = useCallback((id: string) => {
    setSelected(id);
    const node = listRef.current?.querySelector<HTMLElement>(`[data-stop="${id}"]`);
    if (node) {
      node.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      if (window.matchMedia("(max-width: 980px)").matches) setShowMap(false);
    }
  }, []);

  function reorder(ids: string[]) {
    if (!day) return;
    // Optimistic update, then server reschedules times & legs.
    const byId = new Map(day.stops.map((s) => [s.id, s]));
    setTrip((tr) => ({ ...tr, days: tr.days.map((d) => (d.id === day.id ? { ...d, stops: ids.map((id) => byId.get(id)!).filter(Boolean) } : d)) }));
    run(() => reorderStopsAction(trip.id, day.id, ids));
  }
  function move(id: string, delta: number) {
    if (!day) return;
    const ids = day.stops.map((s) => s.id);
    const i = ids.indexOf(id);
    const j = i + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    reorder(ids);
  }
  function onDrop(targetId: string) {
    if (!day || !dragId || dragId === targetId) return;
    const ids = day.stops.map((s) => s.id).filter((x) => x !== dragId);
    ids.splice(ids.indexOf(targetId), 0, dragId);
    setDragId(null);
    setOverId(null);
    reorder(ids);
  }

  const usedPlaceIds = new Set(trip.days.flatMap((d) => d.stops.map((s) => s.placeId)).filter(Boolean));
  // The day's route for Google Maps: accommodation → stops (each once) → accommodation.
  const routeMode = prefs?.transport === "driving" ? "driving" : prefs?.transport === "cycling" ? "cycling" : prefs?.transport === "walking" ? "walking" : "transit";
  const dayRouteLinks = googleMapsRouteLinks(
    routePoints(
      (day?.stops ?? [])
        // Days with logistics already contain the accommodation (start, check-in, return) and
        // airport/station steps in the right order; older trips get the accommodation added at both ends.
        .filter((s) => s.lat != null && s.lng != null)
        .map((s) => ({ lat: s.lat!, lng: s.lng!, skip: (s.kind === "meal" || s.kind === "break") && !s.placeId })),
      hasLogistics ? null : home,
    ),
    routeMode,
  );
  const estimateLegs = day?.stops.some((s) => s.travelSource === "estimate");
  // Getting from the accommodation to the first stop of the day, and back after the last (estimates).
  const located = mapStops;
  const homeLeg = (to: { lat: number; lng: number } | undefined) => {
    if (!home || !to) return null;
    const mode = chooseMode(prefs.transport, haversineMeters(home, to));
    return { mode, ...estimateLeg(home, to, mode) };
  };
  // Older trips (planned before logistics stops existed) still show the estimated first/last legs.
  const fromHome = day?.kind === "travel" || hasLogistics ? null : homeLeg(located[0]);
  const backHome = day?.kind === "travel" || hasLogistics ? null : homeLeg(located[located.length - 1]);

  /** "12 min · 900 m · approx." under a stop: how to get to the next one. */
  function legLine(s: StopView, i: number) {
    if (!day || i >= day.stops.length - 1) return null;
    const lv = liveLegs?.[s.id];
    const minutes = lv?.minutes ?? s.travelMinutes;
    const meters = lv ? lv.meters : s.travelMeters;
    if (minutes == null || !s.travelMode || minutes <= 0) return null;
    const next = day.stops[i + 1];
    const journey = s.kind === "transport" && s.intercity ? s.intercity : null;
    const fixedLabel = s.logistics?.fixedLeg?.label;
    if (!fixedLabel && !lv && !((meters ?? 0) >= 40 || journey || next?.intercity)) return null;
    return (
      <p className={`leg ${lv ? "leg--live" : ""}`}>
        <Icon name={MODE_ICON[s.travelMode]} />
        {fixedLabel ? <bdi>{fixedLabel}</bdi> : next?.intercity && !next.intercity.fromStation ? t(`transfer.to_${next.intercity.mode}`) : journey && !next?.logistics ? t("transfer.from", { place: journey.to }) : t(`modes.${s.travelMode}`)}{" "}
        · {formatDuration(minutes, locale)}
        {meters ? ` · ${formatDistance(meters, locale, units)}` : ""}
        {lv ? <> · <span className="google-credit">Google Maps</span></> : s.travelSource === "estimate" ? ` · ${fixedLabel ? t("typical") : t("approx")}` : ""}
      </p>
    );
  }

  if (!trip.days.length) {
    return (
      <section className="section" style={{ paddingBlockStart: "calc(var(--header-h) + 4rem)" }}>
        <div className="container container--narrow empty">
          <h1>{trip.title}</h1>
          <p className="muted">{t("notGenerated")}</p>
          <button type="button" className="btn btn--primary" disabled={pending} onClick={() => run(() => regenerateTripAction(trip.id), t("generated"))}>
            {pending ? <span className="spinner" /> : <Icon name="sparkles" />}
            {t("generateNow")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className={`workspace ${showMap ? "show-map" : ""}`}>
      <div className="workspace__list" ref={listRef} style={{ position: "relative" }}>
        <div className="workspace__head stack" style={{ gap: 12 }}>
          <Link href="/trips" className="back-link">
            <Icon name="arrowLeft" className="flip-rtl" style={{ inlineSize: 14, blockSize: 14 }} /> {t("backToTrips")}
          </Link>
          <h1 className="visually-hidden">{trip.title}</h1>
          <div className="title-edit">
            <label htmlFor="trip-title" className="visually-hidden">{t("tripTitle")}</label>
            <input
              id="trip-title"
              className="input"
              value={title}
              maxLength={140}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => title.trim() && title !== trip.title && run(() => updateTripMetaAction(trip.id, { title }), t("saved"))}
              style={{ border: "1px solid transparent", paddingInline: 8, minBlockSize: 44, background: "transparent" }}
            />
          </div>
          <div className="meta-line">
            <span><Icon name="pin" />{trip.destinationName}</span>
            {trip.startDate ? <span><Icon name="calendar" />{trip.endDate && trip.endDate !== trip.startDate ? <>{formatDate(trip.startDate, locale)} – {formatDate(trip.endDate, locale)}</> : <>{formatDate(trip.startDate, locale)} · {t("oneDay")}</>}</span> : null}
            <span><Icon name="users" />{t("travellers", { n: trip.adults + trip.children })}</span>
            <span className="badge badge--outline">{trip.generationSource === "ai" ? t("sourceAi") : t("sourceRules")}</span>
          </div>
          {planning.suggestion ? (
            <SplitSuggestionCard
              planning={planning}
              busy={pending}
              onAccept={(c) => run(() => acceptSplitAction(trip.id, c), t("reorganized"))}
              onDecline={() => run(() => declineSplitAction(trip.id))}
            />
          ) : null}
          {planning.nearbyOff && !segments ? (
            <button type="button" className="btn btn--sm btn--ghost" style={{ justifySelf: "start" }} disabled={pending} onClick={() => run(() => setSuggestNearbyAction(trip.id, true))}>
              <Icon name="compass" />{t("suggestNearbyOn")}
            </button>
          ) : null}
          {segments ? <RouteSummary segments={segments} busy={pending} onReset={() => run(() => resetSplitAction(trip.id), t("reorganized"))} /> : null}
          <AccommodationPanel
            accommodation={prefs.accommodation}
            stays={prefs.stays ?? null}
            segments={segments}
            onSaveStay={(slug, st) => run(() => setStayAction(trip.id, slug, st), t("reorganized"))}
            stayAreas={planning.stayAreas}
            baseName={trip.destinationName}
            center={center}
            busy={pending}
            onSave={(a) => run(() => setAccommodationAction(trip.id, a), t("reorganized"))}
            onShowArea={(a: StayArea) => {
              const i = trip.days.findIndex((d) => d.destinationId === a.destinationId);
              if (i >= 0) setDayIdx(i);
              setArea({ lat: a.lat, lng: a.lng, label: a.area ? `${a.area}, ${a.city}` : a.city });
              if (window.matchMedia("(max-width: 980px)").matches) setShowMap(true);
            }}
          />
          <TravelPanel
            prefs={prefs}
            destinationSlug={trip.destinationSlug}
            center={center}
            busy={pending}
            timeFormat={timeFormat}
            onSave={(v) => run(() => setLogisticsAction(trip.id, v), t("reorganized"))}
          />
          {budget ? (
            <BudgetPanel
              tripId={trip.id}
              currency={trip.currency}
              travellers={Math.max(1, trip.adults + trip.children)}
              days={trip.days.map((d) => ({ dayIndex: d.dayIndex, date: d.date }))}
              budgetPerPerson={prefs.budgetPerPerson ?? null}
              budgetSplit={prefs.budgetSplit ?? null}
              initial={budget}
            />
          ) : null}
          <ExportLinks tripId={trip.id} />
          <div className="cluster" style={{ gap: 8 }}>
            <label className="visually-hidden" htmlFor="trip-status">{t("status")}</label>
            <select id="trip-status" className="select" style={{ inlineSize: "auto", minBlockSize: 36, paddingBlock: 4, fontSize: 14 }} value={trip.status} onChange={(e) => run(() => updateTripMetaAction(trip.id, { status: e.target.value as TripView["status"] }), t("saved"))}>
              {(["draft", "planned", "completed"] as const).map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
            </select>
            <button type="button" className="btn btn--sm" disabled={pending} onClick={() => confirm(t("confirmRegenerateTrip")) && run(() => regenerateTripAction(trip.id), t("regenerated"))}>
              <Icon name="refresh" />{t("regenerateTrip")}
            </button>
            <button type="button" className="btn btn--sm" disabled={pending} onClick={() => start(() => duplicateTripAction(trip.id))}>
              <Icon name="copy" />{t("duplicate")}
            </button>
            <button type="button" className="btn btn--sm btn--danger" disabled={pending} onClick={() => confirm(t("confirmDelete")) && start(() => deleteTripAction(trip.id))}>
              <Icon name="trash" />{t("delete")}
            </button>
          </div>
          <details>
            <summary className="small" style={{ cursor: "pointer", fontWeight: 600, color: "var(--color-heading)" }}>{t("bookingLinks")}</summary>
            <div className="stack" style={{ marginBlockStart: 12 }}>
              {(["accommodation", "flights", "activities", "luggage", "transport"] as const).map((cat) => (
                <div key={cat}>
                  <p className="small muted" style={{ marginBlockEnd: 6 }}>{t(`linkCategories.${cat}`)}</p>
                  <OutboundLinks links={externalLinks.filter((l) => l.category === cat)} />
                </div>
              ))}
              <p className="small muted">{t("externalNote")} <PartnerDisclosure links={externalLinks} /></p>
            </div>
          </details>
        </div>

        <div className="day-tabs" role="tablist" aria-label={t("days")}>
          {trip.days.map((d, i) => (
            <button key={d.id} type="button" role="tab" className="day-tab" aria-selected={i === dayIdx} aria-controls="day-panel" onClick={() => { setDayIdx(i); setSelected(null); setArea(null); }}>
              <strong>{t("dayN", { n: i + 1 })}</strong>
              {d.date ? formatDate(d.date, locale, { weekday: "short", day: "numeric", month: "short" }) : null}
              {segments ? (
                <span className="day-tab__place">
                  {d.kind === "travel" ? <Icon name="arrowRight" className="flip-rtl" /> : d.kind === "day_trip" ? <Icon name="compass" /> : null}
                  {segmentOf(d)?.name ?? trip.destinationName}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        {day ? (
          <div className="day-body" id="day-panel" role="tabpanel">
            <div className="day-head">
              <div>
                <h2>{day.title}</h2>
                <p className="small muted" style={{ margin: 0 }}>
                  {day.date ? formatDate(day.date, locale, { weekday: "long", day: "numeric", month: "long" }) : null}
                  {segments ? ` · ${day.kind === "travel" ? t("kinds.travel") : day.kind === "day_trip" ? t("kinds.day_trip", { place: dayPlaceName }) : dayPlaceName}` : null}
                </p>
              </div>
              <div className="cluster" style={{ gap: 6 }}>
                <button type="button" className="btn btn--sm" disabled={pending} onClick={() => run(() => regenerateDayAction(trip.id, day.id), t("dayRegenerated"))}>
                  <Icon name="shuffle" />{t("regenerateDay")}
                </button>
                {dayRouteLinks.map((url, k) => (
                  <a key={url} className="btn btn--sm" href={url} target="_blank" rel="noopener noreferrer">
                    <Icon name="route" />{dayRouteLinks.length > 1 ? t("openInMapsPart", { n: k + 1, total: dayRouteLinks.length }) : t("openInMaps")}
                  </a>
                ))}
                {googleTimes ? (
                  <button type="button" className="btn btn--sm" disabled={liveLoading || Boolean(liveLegs)} aria-pressed={Boolean(liveLegs)} onClick={loadLive}>
                    {liveLoading ? <span className="spinner" /> : <Icon name="clock" />}
                    {liveLegs ? t("live.shown") : t("live.show")}
                  </button>
                ) : null}
              </div>
            </div>
            <WhyThisPlan reasons={day.why ?? []} />
            {liveLegs ? <p className="small muted live-note" role="status">{t("live.note")}</p> : null}
            {liveNote ? <p className="small muted live-note" role="status">{t(`live.${liveNote}`)}</p> : null}
            <p className="small muted">{t("dragHint")}</p>
            {fromHome ? (
              <p className="leg leg--home">
                <Icon name="home" />
                {t("fromAccommodation", { place: home!.label })} · <Icon name={MODE_ICON[fromHome.mode]} />{formatDuration(fromHome.minutes, locale)} · {formatDistance(fromHome.meters, locale, units)} · {t("approx")}
              </p>
            ) : null}

            <ol className="timeline">
              {day.stops.map((s, i) => {
                const n = numbering.get(s.id);
                const isMealLike = s.kind === "meal" || (s.kind === "break" && s.mealType);
                const label = stopLabel(s);
                const mealUrl = isMealLike && !s.placeId ? restaurantSearchUrl({ mealType: s.mealType, foodPrefs: prefs?.foodPrefs, near: s.lat != null ? { lat: s.lat, lng: s.lng! } : null, area: s.title, city: dayPlaceName }) : null;
                const journey = s.kind === "transport" && s.intercity ? s.intercity : null;
                if (s.logistics) {
                  return (
                    <li key={s.id} data-stop={s.id} className={`stop stop--logistics ${selected === s.id ? "is-selected" : ""}`}>
                      <div className="stop__time">{shownTime(s) ? formatTime(shownTime(s)!, locale, timeFormat) : ""}</div>
                      <div>
                        <div className="stop__card">
                          <div className="stop__row">
                            {s.lat != null && !atStay(s) ? (
                              <button type="button" className="stop__marker stop__marker--logistics" onClick={() => setSelected(s.id)} aria-label={t("showOnMap")}>
                                <Icon name={s.logistics.role === "arrival" || s.logistics.role === "departure" ? (s.logistics.travelMode === "train" ? "train" : s.logistics.travelMode === "bus" ? "bus" : "plane") : ROLE_ICON[s.logistics.role!]} />
                              </button>
                            ) : (
                              <span className="stop__marker stop__marker--logistics" aria-hidden><Icon name={ROLE_ICON[s.logistics.role!]} /></span>
                            )}
                            <div className="stop__main">
                              <p className="stop__title stop__title--static">{label}</p>
                              <LogisticsBody stop={s} dayStops={day.stops} timeFormat={timeFormat} units={units} />
                            </div>
                          </div>
                        </div>
                        {legLine(s, i)}
                      </div>
                    </li>
                  );
                }
                return (
                  <li
                    key={s.id}
                    data-stop={s.id}
                    className={`stop stop--${s.kind === "meal" ? "meal" : s.kind === "break" ? "break" : journey ? "journey" : "place"} ${selected === s.id ? "is-selected" : ""} ${dragId === s.id ? "is-dragging" : ""} ${overId === s.id ? "is-drop-target" : ""}`}
                    draggable
                    onDragStart={(e) => { setDragId(s.id); e.dataTransfer.effectAllowed = "move"; }}
                    onDragOver={(e) => { e.preventDefault(); setOverId(s.id); }}
                    onDragLeave={() => setOverId((o) => (o === s.id ? null : o))}
                    onDrop={(e) => { e.preventDefault(); onDrop(s.id); }}
                    onDragEnd={() => { setDragId(null); setOverId(null); }}
                  >
                    <div className="stop__time">{shownTime(s) ? formatTime(shownTime(s)!, locale, timeFormat) : ""}</div>
                    <div>
                      <div className="stop__card">
                        <div className="stop__row">
                          <button type="button" className="stop__marker" onClick={() => setSelected(s.id)} aria-label={t("showOnMap")}>
                            {journey ? <Icon name={JOURNEY_ICON[journey.mode]} /> : n ?? <Icon name={s.kind === "meal" ? "utensils" : s.kind === "break" ? "coffee" : "pin"} />}
                          </button>
                          <div className="stop__main">
                            <button type="button" className="stop__title" onClick={() => setSelected(s.id)} aria-expanded={selected === s.id}>
                              {label}
                            </button>
                            <div className="stop__meta">
                              <span>{formatDuration(s.durationMin, locale)}</span>
                              {s.costMin != null && s.costMax != null && s.costCurrency ? (
                                <span>
                                  {formatMoney(s.costMin, s.costCurrency, locale)}–{formatMoney(s.costMax, s.costCurrency, locale)} {s.costBasis === "per_person" ? t("perPerson") : t("total")} · {s.costStatus === "confirmed" ? t("confirmed") : t("estimated")}
                                </span>
                              ) : s.kind === "attraction" || s.kind === "activity" ? (
                                <AdmissionInfo admission={s.admission} compact={selected !== s.id} />
                              ) : null}
                              {s.locked ? <span className="lock-on"><Icon name="lock" style={{ display: "inline", inlineSize: 12, verticalAlign: -1 }} /> {t("locked")}</span> : null}
                            </div>
                            {s.description ? <p className="stop__desc">{s.description}</p> : null}
                            {s.officialUrl && s.officialUrl !== s.linkUrl ? (
                              <a className="stop__official" href={s.officialUrl} target="_blank" rel="noopener noreferrer">
                                <Icon name={s.ticketed ? "ticket" : "external"} className={s.ticketed ? undefined : "flip-rtl"} />
                                {s.ticketed ? t("ticketsOfficial") : t("hoursAdmissionOfficial")}
                              </a>
                            ) : null}
                            {journey && selected !== s.id ? <JourneyDetails info={journey} linkUrl={s.linkUrl} /> : null}
                            {selected === s.id && journey ? <JourneyDetails info={journey} linkUrl={s.linkUrl} /> : null}
                            {selected === s.id && !journey ? (
                              <div className="stop__actions">
                                {mealUrl ? (
                                  <a className="btn btn--sm btn--gold" href={mealUrl} target="_blank" rel="noopener noreferrer">
                                    <Icon name="search" />{t("findFood", { meal: t(`meals.${s.mealType ?? "lunch"}`) })}
                                  </a>
                                ) : null}
                                {(s.kind === "attraction" || s.kind === "activity" || s.kind === "custom") && s.lat != null ? (
                                  <a className="btn btn--sm" href={googleMapsPlaceUrl(s.title, dayPlaceName)} target="_blank" rel="noopener noreferrer">
                                    <Icon name="external" className="flip-rtl" />{t("details")}
                                  </a>
                                ) : null}
                                {s.linkUrl ? <a className="btn btn--sm" href={s.linkUrl} target="_blank" rel="noopener noreferrer">{s.linkLabel || t("website")}</a> : null}
                                <button type="button" className={`btn btn--sm ${s.locked ? "lock-on" : ""}`} aria-pressed={s.locked} onClick={() => run(() => toggleLockAction(trip.id, s.id, !s.locked))}>
                                  <Icon name={s.locked ? "lock" : "unlock"} />{s.locked ? t("unlock") : t("lock")}
                                </button>
                                {(s.kind === "attraction" || s.kind === "activity") && !s.locked ? (
                                  <button type="button" className="btn btn--sm" disabled={pending} onClick={() => run(() => replaceStopAction(trip.id, s.id), t("replaced"))}>
                                    <Icon name="shuffle" />{t("replace")}
                                  </button>
                                ) : null}
                                <label className="visually-hidden" htmlFor={`dur-${s.id}`}>{t("duration")}</label>
                                <select id={`dur-${s.id}`} className="select" style={{ inlineSize: "auto", minBlockSize: 36, paddingBlock: 4, fontSize: 13 }} value={DURATIONS.includes(s.durationMin) ? s.durationMin : ""} onChange={(e) => run(() => updateStopAction(trip.id, s.id, { durationMin: Number(e.target.value) }))}>
                                  {!DURATIONS.includes(s.durationMin) ? <option value="">{formatDuration(s.durationMin, locale)}</option> : null}
                                  {DURATIONS.map((d) => <option key={d} value={d}>{formatDuration(d, locale)}</option>)}
                                </select>
                                {trip.days.length > 1 ? (
                                  <>
                                    <label className="visually-hidden" htmlFor={`mv-${s.id}`}>{t("moveToDay")}</label>
                                    <select id={`mv-${s.id}`} className="select" style={{ inlineSize: "auto", minBlockSize: 36, paddingBlock: 4, fontSize: 13 }} value="" onChange={(e) => e.target.value && run(() => moveStopAction(trip.id, s.id, e.target.value), t("moved"))}>
                                      <option value="">{t("moveToDay")}</option>
                                      {trip.days.filter((d) => d.id !== day.id).map((d) => <option key={d.id} value={d.id}>{t("dayN", { n: d.dayIndex + 1 })}</option>)}
                                    </select>
                                  </>
                                ) : null}
                                <button type="button" className="btn btn--sm btn--icon" aria-label={t("moveUp")} disabled={i === 0 || pending} onClick={() => move(s.id, -1)}>
                                  <Icon name="chevronDown" style={{ transform: "rotate(180deg)" }} />
                                </button>
                                <button type="button" className="btn btn--sm btn--icon" aria-label={t("moveDown")} disabled={i === day.stops.length - 1 || pending} onClick={() => move(s.id, 1)}>
                                  <Icon name="chevronDown" />
                                </button>
                                <button type="button" className="btn btn--sm btn--danger" disabled={pending || s.locked} onClick={() => run(() => removeStopAction(trip.id, s.id), t("removed"))}>
                                  <Icon name="trash" />{t("remove")}
                                </button>
                              </div>
                            ) : null}
                          </div>
                          <span className="stop__handle" aria-hidden title={t("drag")}>
                            <Icon name="grip" />
                          </span>
                        </div>
                      </div>
                      {legLine(s, i)}
                    </div>
                  </li>
                );
              })}
            </ol>
            {backHome && day.stops.length ? (
              <p className="leg leg--home">
                <Icon name="home" />
                {t("backToAccommodation", { place: home!.label })} · <Icon name={MODE_ICON[backHome.mode]} />{formatDuration(backHome.minutes, locale)} · {formatDistance(backHome.meters, locale, units)} · {t("approx")}
              </p>
            ) : null}
            {estimateLegs ? <p className="small muted">{t("estimateNote")}</p> : null}

            <button type="button" className="btn btn--block" style={{ marginBlockStart: 12 }} onClick={() => setAdding(true)}>
              <Icon name="plus" />{t("addStop")}
            </button>
          </div>
        ) : null}
        {pending ? (
          <div className="busy-overlay" aria-live="polite">
            <span className="spinner" style={{ inlineSize: 28, blockSize: 28, color: "var(--tp-navy)" }} />
            <span className="visually-hidden">{t("working")}</span>
          </div>
        ) : null}
      </div>

      <div className="workspace__map">
        <TripMap stops={mapStops} selectedId={selected} onSelect={selectStop} home={home} area={area} center={dayCenter} active={showMap} />
      </div>

      <button type="button" className="btn btn--primary workspace__mobile-toggle" onClick={() => setShowMap((m) => !m)} aria-pressed={showMap}>
        <Icon name={showMap ? "calendar" : "map"} />
        {showMap ? t("showList") : t("showMap")}
      </button>

      {adding && day ? (
        <AddStopDialog
          onClose={() => setAdding(false)}
          candidates={candidates.filter((c) => !usedPlaceIds.has(c.id) && c.destinationId === (day.destinationId ?? trip.destinationId))}
          center={dayCenter}
          onAddPlace={(placeId) => { setAdding(false); run(() => addPlaceStopAction(trip.id, day.id, placeId), t("added")); }}
          onAddCustom={(c) => { setAdding(false); run(() => addCustomStopAction(trip.id, day.id, c), t("added")); }}
        />
      ) : null}

      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </div>
  );
}

function AddStopDialog({ onClose, candidates, center, onAddPlace, onAddCustom }: { onClose: () => void; candidates: CandidateOption[]; center: { lat: number; lng: number }; onAddPlace: (id: string) => void; onAddCustom: (c: { title: string; lat: number | null; lng: number | null; durationMin: number }) => void }) {
  const t = useTranslations("itinerary");
  const locale = useLocale();
  const ref = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<"places" | "custom">(candidates.length ? "places" : "custom");
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [duration, setDuration] = useState(60);
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    const close = () => onClose();
    d?.addEventListener("close", close);
    return () => d?.removeEventListener("close", close);
  }, [onClose]);
  const list = candidates.filter((c) => c.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="add-title">
      <div className="dialog__head">
        <h2 id="add-title">{t("addStop")}</h2>
        <button type="button" className="btn btn--icon btn--ghost" aria-label={t("close")} onClick={() => ref.current?.close()}>
          <Icon name="close" />
        </button>
      </div>
      <div className="dialog__body">
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "places"} onClick={() => setTab("places")}>{t("fromGuide")}</button>
          <button type="button" role="tab" aria-selected={tab === "custom"} onClick={() => setTab("custom")}>{t("custom")}</button>
        </div>
        {tab === "places" ? (
          <>
            <label className="visually-hidden" htmlFor="add-q">{t("search")}</label>
            <input id="add-q" className="input" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
            {list.length ? (
              <ul className="option-list">
                {list.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => onAddPlace(c.id)}>
                      <span><strong>{c.name}</strong>{c.neighborhood ? <><br /><span className="small muted">{c.neighborhood}</span></> : null}</span>
                      <Icon name="plus" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">{t("noCandidates")}</p>
            )}
          </>
        ) : (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) onAddCustom({ title: name.trim(), lat: point?.lat ?? null, lng: point?.lng ?? null, durationMin: duration });
            }}
          >
            <div className="field">
              <label htmlFor="custom-name">{t("customName")}</label>
              <input id="custom-name" className="input" value={name} maxLength={140} required onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="custom-dur">{t("duration")}</label>
              <select id="custom-dur" className="select" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
                {DURATIONS.map((d) => <option key={d} value={d}>{formatDuration(d, locale)}</option>)}
              </select>
            </div>
            <LocationPicker center={center} value={point} onChange={setPoint} />
            <button type="submit" className="btn btn--primary">{t("add")}</button>
          </form>
        )}
      </div>
    </dialog>
  );
}
