/**
 * "Why this plan": short, factual reasons for how a day was put together, derived only from the
 * day's actual stops and the traveller's own answers (never invented). Rendered in the visitor's
 * language by the UI from these codes.
 */
import type { Interest, TripPreferences } from "./types";
import { isLighterDay } from "./engine";

export type DayReason =
  | { code: "arrival" }
  | { code: "departure" }
  | { code: "travel"; to: string }
  | { code: "dayTrip"; to: string }
  | { code: "area"; areas: string[]; km: number | null }
  | { code: "interests"; interests: Interest[] }
  | { code: "lighter" }
  | { code: "family" }
  | { code: "free"; n: number }
  | { code: "mobility" };

export interface ExplainStop {
  kind: string;
  placeId: string | null;
  travelMode: string | null;
  travelMeters: number | null;
  role?: string | null;
  intercityTo?: string | null;
}

export interface ExplainPlace {
  tags: string[];
  neighborhood: string | null;
  free: boolean;
}

export function explainDay(
  day: { dayIndex: number; kind: "normal" | "travel" | "day_trip"; stops: ExplainStop[] },
  places: Map<string, ExplainPlace>,
  prefs: Pick<TripPreferences, "interests" | "children" | "pace" | "activityBalance"> & Partial<Pick<TripPreferences, "companions" | "admissionPreference" | "budgetCategory" | "mobility">>,
  totalDays: number,
): DayReason[] {
  const out: DayReason[] = [];
  const sights = day.stops.filter((s) => (s.kind === "attraction" || s.kind === "activity") && s.placeId && places.has(s.placeId));
  const info = sights.map((s) => places.get(s.placeId!)!);

  const journey = day.stops.find((s) => s.intercityTo);
  if (day.kind === "travel" && journey?.intercityTo) out.push({ code: "travel", to: journey.intercityTo });
  if (day.kind === "day_trip" && journey?.intercityTo) out.push({ code: "dayTrip", to: journey.intercityTo });
  if (day.stops.some((s) => s.role === "arrival")) out.push({ code: "arrival" });
  if (day.stops.some((s) => s.role === "departure")) out.push({ code: "departure" });

  if (sights.length) {
    const areas = [...new Set(info.map((p) => p.neighborhood).filter(Boolean) as string[])].slice(0, 2);
    const walked = day.stops.filter((s) => s.travelMode === "walking" && s.travelMeters != null).reduce((a, s) => a + (s.travelMeters ?? 0), 0);
    const km = walked > 0 ? Math.max(0.5, Math.round((walked / 1000) * 2) / 2) : null;
    if (areas.length || km != null) out.push({ code: "area", areas, km });
    const wanted = new Set<string>(prefs.interests);
    const matched = [...new Set(info.flatMap((p) => p.tags).filter((t) => wanted.has(t)))].slice(0, 3) as Interest[];
    if (matched.length) out.push({ code: "interests", interests: matched });
  }
  if (day.kind === "normal" && isLighterDay(prefs, day.dayIndex, totalDays)) out.push({ code: "lighter" });
  if ((prefs.children > 0 || prefs.companions === "family") && info.some((p) => p.tags.includes("family"))) out.push({ code: "family" });
  const free = info.filter((p) => p.free).length;
  if (free && (prefs.admissionPreference === "prefer_free" || prefs.budgetCategory === "budget")) out.push({ code: "free", n: free });
  if (prefs.mobility === "limited") out.push({ code: "mobility" });
  return out.slice(0, 5);
}
