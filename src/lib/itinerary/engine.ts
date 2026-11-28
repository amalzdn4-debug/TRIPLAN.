/**
 * Rules-based itinerary planner. Pure and deterministic (unit-tested), used:
 *  • as the primary planner when no AI provider is configured, and
 *  • as the fallback whenever the AI response is missing or invalid.
 * It only schedules places that exist in the database — it never invents venues or prices.
 */
import { chooseMode, estimateLeg, googleMapsDirectionsUrl, haversineMeters, type LatLng } from "@/lib/geo";
import type { CandidatePlace, IntercityDetails, PlannedDay, PlannedStop, TripPreferences } from "./types";
import { PER_DAY, type DaySlot, type TripSegment } from "./split";
import { admissionScore } from "@/lib/admission";
import { travelPref } from "./types";

/** Getting to/from a station, port or airport around an intercity journey (estimate). */
export const STATION_TRANSFER_MIN = { train: 25, bus: 25, ferry: 30, flight: 90, car: 10 } as const;
/** Most museums close in the late afternoon; we avoid starting one after this time. */
const LATEST_MUSEUM_START = 16 * 60 + 30;
const RADIUS_M = { low: 2_000, medium: 4_000, high: 7_000 } as const;

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
}
export function toHHMM(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function dayStartTime(prefs: Pick<TripPreferences, "morning">): string {
  return prefs.morning === "early" ? "08:00" : "09:30";
}

export function scorePlace(
  p: CandidatePlace,
  prefs: Pick<TripPreferences, "interests" | "children"> & Partial<Pick<TripPreferences, "admissionPreference" | "companions" | "budgetCategory" | "mobility">>,
  seedRank = 0,
): number {
  const interests = new Set<string>(prefs.interests);
  // A budget trip leans towards known-free places even without "prefer free" (half the weight).
  const admission = admissionScore(prefs.admissionPreference, p.admission) || (prefs.budgetCategory === "budget" ? admissionScore("prefer_free", p.admission) / 2 : 0);
  let s = 1 + seedRank + admission;
  for (const tag of p.tags) if (interests.has(tag)) s += 2;
  if (p.tags.includes("landmark")) s += 0.75;
  const family = prefs.children > 0 || prefs.companions === "family";
  if (family && p.tags.includes("family")) s += 1.5;
  if (family && p.tags.includes("nightlife")) s -= 2;
  if (prefs.companions === "friends" && (p.tags.includes("nightlife") || p.tags.includes("local"))) s += 0.5;
  if (prefs.companions === "couple" && (p.tags.includes("photography") || p.tags.includes("relaxation"))) s += 0.5;
  if (prefs.mobility === "limited" && (p.tags.includes("adventure") || p.tags.includes("hiking"))) s -= 3;
  // Widely covered places (many Wikipedia editions) are usually the ones worth the time.
  if (p.popularity) s += Math.min(1.5, p.popularity / 60);
  return s;
}

function orderNearestNeighbour<T extends LatLng>(items: T[], start: LatLng | null): T[] {
  if (items.length <= 1) return items.slice();
  const rest = items.slice();
  const out: T[] = [];
  let cursor: LatLng = start ?? rest[0];
  while (rest.length) {
    let best = 0;
    let bestD = Infinity;
    rest.forEach((p, i) => {
      const d = haversineMeters(cursor, p);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    const [next] = rest.splice(best, 1);
    out.push(next);
    cursor = next;
  }
  return out;
}

interface Orderable extends LatLng {
  durationMin: number;
  museum?: boolean;
}

/** Route cost in metres, with penalties for museums that would start after closing-time risk. */
function routeCost<T extends Orderable>(order: T[], start: LatLng | null, startMinutes: number): number {
  let cost = 0;
  let clock = startMinutes;
  let lunch = false;
  let prev: LatLng | null = start;
  for (const p of order) {
    if (prev) {
      const d = haversineMeters(prev, p);
      cost += d;
      clock += (d * 1.3) / 75; // ~4.5 km/h walking-equivalent, minutes
    }
    if (!lunch && clock >= 12 * 60 + 15) {
      clock += 75;
      lunch = true;
    }
    if (p.museum && clock > LATEST_MUSEUM_START) cost += 3000;
    clock += p.durationMin;
    prev = p;
  }
  return cost;
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  const out: T[][] = [];
  items.forEach((x, i) => {
    for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) out.push([x, ...rest]);
  });
  return out;
}

/** Shortest sensible visiting order: exhaustive for up to 7 stops, nearest-neighbour + 2-opt beyond. */
export function bestOrder<T extends Orderable>(items: T[], start: LatLng | null, startMinutes = 9 * 60): T[] {
  if (items.length <= 1) return items.slice();
  if (items.length <= 7) {
    let best = items;
    let bestCost = Infinity;
    for (const perm of permutations(items)) {
      const c = routeCost(perm, start, startMinutes);
      if (c < bestCost) {
        bestCost = c;
        best = perm;
      }
    }
    return best.slice();
  }
  let route = orderNearestNeighbour(items, start);
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < route.length - 1; i++) {
      for (let j = i + 1; j < route.length; j++) {
        const candidate = [...route.slice(0, i), ...route.slice(i, j + 1).reverse(), ...route.slice(j + 1)];
        if (routeCost(candidate, start, startMinutes) + 1 < routeCost(route, start, startMinutes)) {
          route = candidate;
          improved = true;
        }
      }
    }
  }
  return route;
}

/**
 * Splits places into one compact geographic group per day (balanced k-means), so every day has a
 * similar amount to do and nearby sights are visited together.
 */
export function assignDayGroups(places: CandidatePlace[], scores: Map<string, number>, targets: number[]): CandidatePlace[][] {
  const k = targets.length;
  const groups: CandidatePlace[][] = targets.map(() => []);
  if (!k || !places.length) return groups;
  const wanted = targets.reduce((a, b) => a + b, 0);
  const ranked = [...places].sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0)).slice(0, wanted);
  // Farthest-point seeding from the best place gives well-separated starting centres.
  const centers: LatLng[] = [ranked[0]];
  while (centers.length < Math.min(k, ranked.length)) {
    let far = ranked[0];
    let farD = -1;
    for (const p of ranked) {
      const d = Math.min(...centers.map((c) => haversineMeters(c, p)));
      if (d > farD) {
        farD = d;
        far = p;
      }
    }
    centers.push(far);
  }
  while (centers.length < k) centers.push(centers[centers.length - 1]);
  for (let iter = 0; iter < 8; iter++) {
    groups.forEach((g) => (g.length = 0));
    // Assign the most important places first so they get their nearest centre.
    for (const p of ranked) {
      const order = centers.map((c, i) => ({ i, d: haversineMeters(c, p) })).sort((a, b) => a.d - b.d);
      const slot = order.find((o) => groups[o.i].length < targets[o.i]) ?? order[0];
      groups[slot.i].push(p);
    }
    groups.forEach((g, i) => {
      if (g.length) centers[i] = { lat: g.reduce((s, p) => s + p.lat, 0) / g.length, lng: g.reduce((s, p) => s + p.lng, 0) / g.length };
    });
  }
  return groups;
}

/** Pick a geographically coherent set of places for one day. */
export function pickDayCluster(pool: CandidatePlace[], scores: Map<string, number>, count: number, radius: number, seed: CandidatePlace[] = []): CandidatePlace[] {
  const chosen = seed.slice();
  const available = pool.filter((p) => !chosen.some((c) => c.id === p.id)).sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));
  if (!chosen.length && available.length) chosen.push(available.shift()!);
  while (chosen.length < count && available.length) {
    const center = { lat: chosen.reduce((s, p) => s + p.lat, 0) / chosen.length, lng: chosen.reduce((s, p) => s + p.lng, 0) / chosen.length };
    let bestIdx = -1;
    let bestValue = -Infinity;
    available.forEach((p, i) => {
      const d = haversineMeters(center, p);
      // Prefer high-interest places, penalise distance; hard preference for the radius.
      const value = (scores.get(p.id) ?? 0) - d / 1500 - (d > radius ? 100 : 0);
      if (value > bestValue) {
        bestValue = value;
        bestIdx = i;
      }
    });
    if (bestIdx < 0) break;
    chosen.push(available.splice(bestIdx, 1)[0]);
  }
  return chosen;
}

function attractionStop(p: CandidatePlace, locked = false): PlannedStop {
  return {
    kind: p.kind === "activity" ? "activity" : "attraction",
    title: p.name,
    placeId: p.id,
    lat: p.lat,
    lng: p.lng,
    durationMin: p.durationMin ?? 90,
    locked,
  };
}

function mealStop(mealType: NonNullable<PlannedStop["mealType"]>, near: CandidatePlace | PlannedStop | null, duration: number): PlannedStop {
  const area = near ? ("neighborhood" in near && near.neighborhood ? near.neighborhood : "title" in near ? near.title : (near as CandidatePlace).name) : "";
  return {
    kind: mealType === "snack" ? "break" : "meal",
    mealType,
    // Generic meal blocks store the area name; the UI renders "Lunch near {area}" in the user's language
    // and links to a live map search filtered by the traveller's food preferences.
    title: area,
    lat: near?.lat ?? null,
    lng: near?.lng ?? null,
    durationMin: duration,
    locked: false,
  };
}

/** Recomputes start times and travel legs for an ordered list of stops. */
export function scheduleDay(stops: PlannedStop[], startTime: string, transport: TripPreferences["transport"] | "step_free"): PlannedStop[] {
  let cursor = toMinutes(startTime);
  const out = stops.map((s) => ({ ...s }));
  // A journey stop without a known station sits at the destination centre: the transfer to/from the
  // station is a fixed estimate. With a known station it is a normal leg to real coordinates.
  const unplacedJourney = (s: PlannedStop | undefined) => Boolean(s?.details?.intercity && !s.details.intercity.fromStation);
  out.forEach((stop, i) => {
    const notBefore = stop.details?.notBefore;
    if (notBefore && cursor < toMinutes(notBefore)) cursor = toMinutes(notBefore);
    if (stop.mealType === "lunch" && cursor < toMinutes("12:00") && toMinutes("12:00") - cursor <= 60) cursor = toMinutes("12:00");
    if (stop.mealType === "dinner" && cursor < toMinutes("19:00")) cursor = toMinutes("19:00");
    stop.startTime = toHHMM(cursor);
    cursor += stop.durationMin;
    const next = out[i + 1];
    const fixed = stop.details?.fixedLeg;
    const transferMode = (s: PlannedStop) => s.details?.intercity?.mode ?? "train";
    if (next && fixed) {
      // A verified typical time (e.g. the airport train) or "already there" (0).
      stop.travelMode = fixed.mode;
      stop.travelMinutes = fixed.minutes;
      stop.travelMeters = null;
      stop.travelSource = "estimate";
      cursor += fixed.minutes;
    } else if (next && (unplacedJourney(next) || unplacedJourney(stop))) {
      // Getting to the station/airport before an intercity leg, or from it afterwards (estimate).
      const minutes = unplacedJourney(next) ? STATION_TRANSFER_MIN[transferMode(next)] : Math.min(30, STATION_TRANSFER_MIN[transferMode(stop)]);
      stop.travelMode = transferMode(unplacedJourney(next) ? next : stop) === "car" ? "driving" : "transit";
      stop.travelMinutes = minutes;
      stop.travelMeters = null;
      stop.travelSource = "estimate";
      cursor += minutes;
    } else if (next && stop.lat != null && stop.lng != null && next.lat != null && next.lng != null) {
      // Keep a provider-supplied leg if one exists and the endpoints haven't changed.
      if (stop.travelSource !== "provider" || stop.travelMinutes == null) {
        const mode = chooseMode(transport, haversineMeters(stop as LatLng, next as LatLng));
        const leg = estimateLeg(stop as LatLng, next as LatLng, mode);
        stop.travelMode = mode;
        stop.travelMinutes = leg.minutes;
        stop.travelMeters = leg.meters;
        stop.travelSource = "estimate";
      }
      cursor += stop.travelMinutes ?? 0;
    } else {
      stop.travelMode = null;
      stop.travelMinutes = null;
      stop.travelMeters = null;
      stop.travelSource = null;
    }
  });
  return out;
}

export interface BuildDayInput {
  dayIndex: number;
  date: string | null;
  prefs: TripPreferences;
  pool: CandidatePlace[]; // places not used on other days
  scores: Map<string, number>;
  lockedStops?: PlannedStop[]; // kept as-is on regeneration
  start?: LatLng | null; // accommodation
  isArrivalDay?: boolean;
  isDepartureDay?: boolean;
  /** Start the day at this time (e.g. after arriving by train). */
  startAt?: string;
  noBreakfast?: boolean;
  noDinner?: boolean;
  /** Adjust the number of sights (e.g. -1 on travel days). */
  targetDelta?: number;
  /** Destination name for the day title when no sights are planned. */
  placeName?: string;
  /** Keep the day's sights within this distance (one-day trips use a tighter area). */
  radiusM?: number;
}

/**
 * Sights per normal day from the traveller's answers: pace, activity balance, day length, mobility,
 * and who is travelling (families with children: at most 3 so there's time for breaks).
 */
export function planTarget(prefs: Pick<TripPreferences, "pace" | "activityBalance" | "children"> & Partial<Pick<TripPreferences, "dayLength" | "mobility" | "companions">>): number {
  let target: number = PER_DAY[prefs.pace];
  if (prefs.activityBalance === "more_activities") target += 1;
  if (prefs.activityBalance === "more_free_time") target -= 1;
  if (prefs.dayLength === "full") target += 1;
  if (prefs.mobility === "limited") target -= 1;
  if (prefs.children > 0 || prefs.companions === "family") target = Math.min(target, 3);
  return Math.max(1, Math.min(5, target));
}

/** On trips of 4+ days, every third day is lighter (one sight fewer) unless the traveller wants it packed. */
export function isLighterDay(prefs: Pick<TripPreferences, "pace" | "activityBalance">, dayIndex: number, days: number): boolean {
  return days >= 4 && prefs.pace !== "relaxed" && prefs.activityBalance !== "more_activities" && dayIndex % 3 === 2 && dayIndex < days - 1;
}

/** Walking radius for a day's sights (smaller when walking is difficult). */
export function dayRadius(prefs: Pick<TripPreferences, "walking"> & Partial<Pick<TripPreferences, "mobility">>): number {
  return prefs.mobility === "limited" ? 1_500 : RADIUS_M[prefs.walking];
}

export function buildDay(input: BuildDayInput): { day: PlannedDay; used: string[] } {
  const { prefs, pool, scores } = input;
  const locked = input.lockedStops ?? [];
  const lockedPlaceIds = new Set(locked.map((s) => s.placeId).filter(Boolean) as string[]);
  let target = planTarget(prefs);
  if (input.isArrivalDay || input.isDepartureDay) target -= 1;
  target += input.targetDelta ?? 0;
  target = Math.max(0, Math.min(5, target));

  const lockedAttractions = locked.filter((s) => s.kind === "attraction" || s.kind === "activity" || s.kind === "custom");
  const seedPlaces: CandidatePlace[] = lockedAttractions
    .filter((s) => s.lat != null && s.lng != null)
    .map((s) => ({ id: s.placeId ?? `locked-${s.title}`, name: s.title, kind: s.kind, tags: [], durationMin: s.durationMin, neighborhood: null, lat: s.lat!, lng: s.lng! }));
  const freePool = pool.filter((p) => !lockedPlaceIds.has(p.id));
  const picked = pickDayCluster(freePool, scores, Math.max(target, seedPlaces.length), input.radiusM ?? dayRadius(prefs), seedPlaces);
  const newPlaces = picked.filter((p) => !seedPlaces.some((s) => s.id === p.id));

  const attractionStops: PlannedStop[] = [
    ...lockedAttractions,
    ...newPlaces.map((p) => attractionStop(p)),
  ];
  const coordsStops = attractionStops.filter((s) => s.lat != null && s.lng != null) as (PlannedStop & LatLng)[];
  const noCoords = attractionStops.filter((s) => s.lat == null || s.lng == null);
  const startTimeForOrder = toMinutes(input.startAt ?? dayStartTime(prefs));
  const museumIds = new Set(picked.filter((p) => p.tags.includes("museums")).map((p) => p.id));
  // Wrappers keep the original stop objects (locked stops are matched by identity below).
  const orderable = coordsStops.map((stop) => ({ stop, lat: stop.lat!, lng: stop.lng!, durationMin: stop.durationMin, museum: stop.placeId ? museumIds.has(stop.placeId) : false }));
  const ordered: PlannedStop[] = [...bestOrder(orderable, input.start ?? null, startTimeForOrder).map((o) => o.stop), ...noCoords];

  const placeById = new Map(picked.map((p) => [p.id, p]));
  const nearFor = (s: PlannedStop | undefined): CandidatePlace | PlannedStop | null => (s ? (s.placeId && placeById.get(s.placeId)) || s : null);
  const lockedMeal = (type: string) => locked.find((s) => s.mealType === type);
  const meal = (type: NonNullable<PlannedStop["mealType"]>, near: PlannedStop | undefined, dur: number) => lockedMeal(type) ?? mealStop(type, nearFor(near), dur);

  // Assemble the day by simulating the clock so meals land at realistic times.
  const startTime = input.startAt ?? (input.isArrivalDay && prefs.departureTime ? toHHMM(Math.max(toMinutes(dayStartTime(prefs)), toMinutes("12:00"))) : dayStartTime(prefs));
  const legMinutes = (a: PlannedStop | undefined, b: PlannedStop | undefined) =>
    a?.lat != null && a?.lng != null && b?.lat != null && b?.lng != null
      ? estimateLeg(a as LatLng, b as LatLng, chooseMode(travelPref(prefs), haversineMeters(a as LatLng, b as LatLng))).minutes
      : 0;
  const stops: PlannedStop[] = [];
  const n = ordered.length;
  let clock = toMinutes(startTime);
  let lunchDone = false;
  let snackDone = false;
  const push = (s: PlannedStop) => {
    clock += legMinutes(stops[stops.length - 1], s);
    if (s.mealType === "lunch" && clock < toMinutes("12:00")) clock = toMinutes("12:00");
    stops.push(s);
    clock += s.durationMin;
  };
  if (!input.isArrivalDay && !input.noBreakfast && clock < toMinutes("11:00")) push(meal("breakfast", ordered[0], 45));
  ordered.forEach((a, i) => {
    const prev = ordered[i - 1];
    const arrive = clock + legMinutes(stops[stops.length - 1], a);
    if (!lunchDone && (arrive >= toMinutes("12:15") || (arrive >= toMinutes("11:30") && arrive + a.durationMin > toMinutes("14:00")))) {
      push(meal("lunch", prev ?? a, 75));
      lunchDone = true;
    }
    if (lunchDone && !snackDone && n >= 3 && clock >= toMinutes("15:30") && clock <= toMinutes("17:30")) {
      push(meal("snack", prev ?? a, 30));
      snackDone = true;
    }
    push(a);
  });
  const last = ordered[n - 1];
  if (!lunchDone && clock <= toMinutes("15:00")) push(meal("lunch", last, 75));
  if (!snackDone && n >= 2 && clock >= toMinutes("15:00") && clock <= toMinutes("17:00")) push(meal("snack", last, 30));
  if (!input.isDepartureDay && !input.noDinner) {
    const gap = toMinutes("19:00") - clock - 15;
    if (gap >= 60) {
      stops.push({ kind: "break", mealType: null, title: last?.title ?? prefs.destinationName, lat: last?.lat ?? null, lng: last?.lng ?? null, durationMin: Math.min(gap, 240), locked: false });
      clock += Math.min(gap, 240);
    }
    const family = prefs.children > 0 || prefs.companions === "family";
    push(meal("dinner", last, family ? 75 : 90));
    if (prefs.interests.includes("nightlife") && !family) push(meal("drinks", last, 75));
  }
  // Any other locked stops (e.g. a locked custom break) that weren't placed yet go at the end.
  for (const s of locked) if (!stops.includes(s)) stops.push(s);

  const scheduled = scheduleDay(stops, startTime, travelPref(prefs));
  const hoods = Array.from(new Set(ordered.map((s) => (s.placeId ? placeById.get(s.placeId)?.neighborhood : null)).filter(Boolean))) as string[];
  const title = hoods.slice(0, 2).join(" · ") || ordered.slice(0, 2).map((s) => s.title).join(" · ") || input.placeName || prefs.destinationName;

  return {
    day: { dayIndex: input.dayIndex, date: input.date, title, startTime, stops: scheduled },
    used: newPlaces.map((p) => p.id),
  };
}

export function enumerateDates(start: string, end: string, maxDays: number): string[] {
  const out: string[] = [];
  let t = Date.parse(start + "T00:00:00Z");
  const stop = Date.parse(end + "T00:00:00Z");
  while (t <= stop && out.length < maxDays) {
    out.push(new Date(t).toISOString().slice(0, 10));
    t += 86_400_000;
  }
  return out;
}

function dayTargets(prefs: TripPreferences, n: number, flags: { arrival: boolean; departure: boolean }): number[] {
  const base = planTarget(prefs);
  return Array.from({ length: n }, (_, i) => Math.max(1, base - ((flags.arrival && i === 0) || (flags.departure && i === n - 1 && n > 1) ? 1 : 0) - (isLighterDay(prefs, i, n) ? 1 : 0)));
}

/** When the traveller is free on arrival day (minutes after midnight) — computed by the logistics module. */
export interface PlanTiming {
  arrivalReady?: number | null;
}

/** Sights on the arrival day depend on when the traveller is actually free in the city. */
function arrivalAdjust(ready: number | null | undefined): { startAt?: string; targetDelta?: number } {
  if (ready == null) return {};
  return { startAt: toHHMM(Math.min(ready, 22 * 60)), targetDelta: ready >= 17 * 60 ? -9 : ready >= 14 * 60 ? -2 : ready >= 12 * 60 ? -1 : 0 };
}

export function buildItinerary(prefs: TripPreferences, places: CandidatePlace[], maxDays: number, timing: PlanTiming = {}): PlannedDay[] {
  const dates = enumerateDates(prefs.startDate, prefs.endDate, maxDays);
  const scores = new Map(places.map((p, i) => [p.id, scorePlace(p, prefs, (places.length - i) / places.length)]));
  const start = prefs.accommodation.lat != null && prefs.accommodation.lng != null ? { lat: prefs.accommodation.lat, lng: prefs.accommodation.lng } : null;
  const arrival = dates.length > 1 && Boolean(prefs.departureTime);
  const departure = dates.length > 1 && Boolean(prefs.returnTime);
  const groups = assignDayGroups(places, scores, dayTargets(prefs, dates.length, { arrival, departure }));
  let remaining = places.slice();
  return dates.map((date, i) => {
    const group = groups[i].filter((p) => remaining.includes(p));
    const { day, used } = buildDay({
      dayIndex: i,
      date,
      prefs,
      // The day's own geographic group first; fall back to anything unused if the group is short.
      // A one-day trip picks its own compact cluster around the best sight (no walking across town).
      pool: dates.length === 1 ? remaining : group.length ? group : remaining,
      ...(dates.length === 1 ? { radiusM: Math.min(2500, dayRadius(prefs)) } : {}),
      scores,
      start,
      isArrivalDay: arrival && i === 0,
      isDepartureDay: departure && i === dates.length - 1,
      ...(isLighterDay(prefs, i, dates.length) ? { targetDelta: -1 } : {}),
      ...(i === 0 ? arrivalAdjust(timing.arrivalReady) : {}),
    });
    remaining = remaining.filter((p) => !used.includes(p.id));
    return day;
  });
}

/* ───────────── Multi-city trips ───────────── */

function intercityStop(from: TripSegment, to: TripSegment, leg: NonNullable<TripSegment["leg"]>, direction: IntercityDetails["direction"]): PlannedStop {
  const mode = leg.mode;
  const travelmode = mode === "car" ? "driving" : "transit";
  return {
    kind: "transport",
    title: to.name,
    lat: to.lat,
    lng: to.lng,
    durationMin: leg.minutes,
    linkUrl: mode === "flight" ? null : googleMapsDirectionsUrl([from, to], travelmode),
    locked: false,
    details: { intercity: { from: from.name, to: to.name, mode, minutes: leg.minutes, direct: leg.direct, source: leg.source, note: leg.note ?? null, distanceKm: leg.distanceKm, direction } },
  };
}

export interface PlanInput {
  prefs: TripPreferences;
  slots: DaySlot[];
  dates: string[];
  /** Candidate places per destination slug. */
  places: Record<string, CandidatePlace[]>;
  /** Locked stops per day index (kept on regeneration). */
  locked?: Record<number, PlannedStop[]>;
  timing?: PlanTiming;
}

/** Builds a multi-city itinerary: stays, travel days between stays and day trips from the base. */
export function buildPlan({ prefs, slots, dates, places, locked = {}, timing = {} }: PlanInput): PlannedDay[] {
  const base = slots[0]?.segment;
  const accommodation = prefs.accommodation.lat != null && prefs.accommodation.lng != null ? { lat: prefs.accommodation.lat, lng: prefs.accommodation.lng } : null;
  const remaining: Record<string, CandidatePlace[]> = Object.fromEntries(Object.entries(places).map(([k, v]) => [k, v.slice()]));
  const scores = new Map<string, number>();
  for (const list of Object.values(places)) list.forEach((p, i) => scores.set(p.id, scorePlace(p, prefs, (list.length - i) / list.length)));

  // Balanced geographic groups per destination, sized by how many normal days are spent there.
  const groupsBySlug: Record<string, CandidatePlace[][]> = {};
  for (const slug of new Set(slots.map((s) => s.segment.slug))) {
    const daySlots = slots.filter((s) => s.segment.slug === slug && s.kind === "normal");
    groupsBySlug[slug] = assignDayGroups(places[slug] ?? [], scores, daySlots.map(() => PER_DAY[prefs.pace]));
  }
  const groupCursor: Record<string, number> = {};
  const nextGroup = (slug: string) => {
    const g = groupsBySlug[slug]?.[groupCursor[slug] ?? 0] ?? [];
    groupCursor[slug] = (groupCursor[slug] ?? 0) + 1;
    return g;
  };
  const take = (slug: string, used: string[]) => {
    remaining[slug] = (remaining[slug] ?? []).filter((p) => !used.includes(p.id));
  };

  return slots.map((slot, i) => {
    const date = dates[i] ?? null;
    const seg = slot.segment;
    const isFirst = i === 0;
    const isLast = i === slots.length - 1 && slots.length > 1;
    const lockedHere = locked[i] ?? [];
    const pool = remaining[seg.slug] ?? [];

    if (slot.kind === "travel" && slot.from && seg.leg) {
      // Breakfast, check out, travel, then a lighter afternoon in the new city.
      const from = slot.from;
      const morning: PlannedStop[] = [mealStop("breakfast", { title: from.name, lat: from.lat, lng: from.lng } as PlannedStop, 45), intercityStop(from, seg, seg.leg, "onward")];
      const departAt = toMinutes(dayStartTime(prefs)) + 45 + STATION_TRANSFER_MIN[seg.leg.mode];
      const arriveAt = departAt + seg.leg.minutes + Math.min(30, STATION_TRANSFER_MIN[seg.leg.mode]);
      const afternoon = buildDay({
        dayIndex: i, date, prefs, pool, scores, lockedStops: lockedHere, start: { lat: seg.lat, lng: seg.lng },
        startAt: toHHMM(arriveAt), noBreakfast: true, isDepartureDay: isLast && Boolean(prefs.returnTime),
        targetDelta: arriveAt >= 17 * 60 ? -9 : arriveAt >= 14 * 60 ? -2 : -1, placeName: seg.name,
      });
      take(seg.slug, afternoon.used);
      const stops = scheduleDay([...morning, ...afternoon.day.stops], dayStartTime(prefs), travelPref(prefs));
      return { dayIndex: i, date, title: `${from.name} → ${seg.name}`, startTime: dayStartTime(prefs), stops, destinationId: seg.destinationId, kind: "travel" as const };
    }

    if (slot.kind === "day_trip" && slot.from && seg.leg) {
      // Out after breakfast, a few sights, back for dinner at the base.
      const from = slot.from;
      const departAt = toMinutes(dayStartTime(prefs)) + 45 + STATION_TRANSFER_MIN[seg.leg.mode];
      const arriveAt = departAt + seg.leg.minutes + Math.min(30, STATION_TRANSFER_MIN[seg.leg.mode]);
      const away = buildDay({
        dayIndex: i, date, prefs, pool, scores, lockedStops: lockedHere, start: { lat: seg.lat, lng: seg.lng },
        startAt: toHHMM(arriveAt), noBreakfast: true, noDinner: true, targetDelta: -1, placeName: seg.name,
      });
      take(seg.slug, away.used);
      const stops: PlannedStop[] = [
        mealStop("breakfast", { title: from.name, lat: from.lat, lng: from.lng } as PlannedStop, 45),
        intercityStop(from, seg, seg.leg, "out"),
        ...away.day.stops.filter((s) => s.kind !== "break"),
        intercityStop(seg, from, seg.leg, "back"),
        mealStop("dinner", { title: from.name, lat: from.lat, lng: from.lng } as PlannedStop, 90),
      ];
      if (prefs.interests.includes("nightlife") && !(prefs.children > 0 || prefs.companions === "family")) stops.push(mealStop("drinks", { title: from.name, lat: from.lat, lng: from.lng } as PlannedStop, 75));
      return { dayIndex: i, date, title: seg.name, startTime: dayStartTime(prefs), stops: scheduleDay(stops, dayStartTime(prefs), travelPref(prefs)), destinationId: seg.destinationId, kind: "day_trip" as const };
    }

    const group = nextGroup(seg.slug).filter((p) => pool.includes(p));
    const { day, used } = buildDay({
      dayIndex: i, date, prefs, pool: group.length ? group : pool, scores, lockedStops: lockedHere,
      start: seg.slug === base?.slug ? accommodation : { lat: seg.lat, lng: seg.lng },
      isArrivalDay: isFirst && slots.length > 1 && Boolean(prefs.departureTime),
      isDepartureDay: isLast && Boolean(prefs.returnTime),
      placeName: seg.name,
      ...(isLighterDay(prefs, i, slots.length) && !isFirst && !isLast ? { targetDelta: -1 } : {}),
      ...(isFirst ? arrivalAdjust(timing.arrivalReady) : {}),
    });
    take(seg.slug, used);
    return { ...day, destinationId: seg.destinationId, kind: "normal" as const };
  });
}
