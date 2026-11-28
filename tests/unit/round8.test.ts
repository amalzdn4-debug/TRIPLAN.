import { describe, it, expect } from "vitest";
import { buildItinerary, planTarget, isLighterDay, scorePlace, dayRadius } from "@/lib/itinerary/engine";
import { explainDay, type ExplainPlace } from "@/lib/itinerary/explain";
import { budgetPlan, summarize, type Expense } from "@/lib/budget";
import { toIcs, toKml, foldLine, isMappable } from "@/lib/trip-export";
import { travelPref } from "@/lib/itinerary/types";
import { chooseMode } from "@/lib/geo";
import { samplePlaces, samplePrefs } from "./fixtures";

const sights = (days: ReturnType<typeof buildItinerary>) => days.map((d) => d.stops.filter((s) => s.kind === "attraction").length);

describe("the planner uses every answer", () => {
  it("sights per day follow pace, balance, day length, mobility and family", () => {
    const p = samplePrefs({ pace: "balanced", dayLength: "flexible" });
    expect(planTarget(p)).toBe(3);
    expect(planTarget({ ...p, dayLength: "full" })).toBe(4);
    expect(planTarget({ ...p, mobility: "limited" })).toBe(2);
    expect(planTarget({ ...p, pace: "packed", activityBalance: "more_activities", children: 2 })).toBe(3);
    expect(planTarget({ ...p, pace: "packed", companions: "family" })).toBe(3);
  });
  it("long trips get a lighter day every third day (not on packed requests)", () => {
    const p = samplePrefs({ pace: "balanced" });
    expect([0, 1, 2, 3, 4, 5].map((i) => isLighterDay(p, i, 6))).toEqual([false, false, true, false, false, false]);
    expect(isLighterDay(p, 2, 3)).toBe(false);
    expect(isLighterDay({ ...p, activityBalance: "more_activities" }, 2, 6)).toBe(false);
    const days = buildItinerary(samplePrefs({ startDate: "2027-05-10", endDate: "2027-05-14" }), samplePlaces(), 30);
    const n = sights(days);
    expect(n[2]).toBe(n[1] - 1);
  });
  it("families: family places first, no late drinks; friends and couples get small nudges", () => {
    const fam = { ...samplePlaces()[0], tags: ["family"] };
    const bar = { ...samplePlaces()[0], tags: ["nightlife"] };
    const f = samplePrefs({ children: 2, interests: ["nightlife"] });
    expect(scorePlace(fam, f)).toBeGreaterThan(scorePlace(bar, f));
    const days = buildItinerary(f, samplePlaces(), 30);
    expect(days.some((d) => d.stops.some((s) => s.mealType === "drinks"))).toBe(false);
    const adults = buildItinerary(samplePrefs({ interests: ["nightlife"] }), samplePlaces(), 30);
    expect(adults.some((d) => d.stops.some((s) => s.mealType === "drinks"))).toBe(true);
    expect(scorePlace(bar, samplePrefs({ companions: "friends", interests: [] }))).toBeGreaterThan(scorePlace(bar, samplePrefs({ interests: [] })));
  });
  it("limited mobility: smaller area, public transport beyond ~500 m, no adventure", () => {
    const p = samplePrefs({ mobility: "limited" });
    expect(dayRadius(p)).toBe(1500);
    expect(travelPref(p)).toBe("step_free");
    expect(travelPref({ ...p, transport: "driving" })).toBe("driving");
    expect(chooseMode("step_free", 300)).toBe("walking");
    expect(chooseMode("step_free", 800)).toBe("transit");
    const adv = { ...samplePlaces()[0], tags: ["adventure"] };
    expect(scorePlace(adv, p)).toBeLessThan(scorePlace(adv, samplePrefs()));
    const days = buildItinerary(p, samplePlaces(), 30);
    const longWalks = days.flatMap((d) => d.stops).filter((s) => s.travelMode === "walking" && (s.travelMeters ?? 0) > 700);
    expect(longWalks).toEqual([]);
  });
  it("a budget trip leans towards known-free places", () => {
    const free = { ...samplePlaces()[0], admission: "free" as const };
    const paid = { ...samplePlaces()[0], admission: "paid" as const };
    const p = samplePrefs({ budgetCategory: "budget" });
    expect(scorePlace(free, p)).toBeGreaterThan(scorePlace(paid, p));
    expect(scorePlace(free, samplePrefs())).toBe(scorePlace(paid, samplePrefs()));
  });
});

describe("why this plan", () => {
  const places = new Map<string, ExplainPlace>([
    ["a", { tags: ["museums", "family"], neighborhood: "Trastevere", free: true }],
    ["b", { tags: ["history"], neighborhood: "Monti", free: false }],
  ]);
  const stops = [
    { kind: "attraction", placeId: "a", travelMode: "walking", travelMeters: 1200, role: null },
    { kind: "meal", placeId: null, travelMode: "walking", travelMeters: 600, role: null },
    { kind: "attraction", placeId: "b", travelMode: null, travelMeters: null, role: null },
  ];
  it("explains with facts from the day and the answers only", () => {
    const r = explainDay({ dayIndex: 2, kind: "normal", stops }, places, samplePrefs({ children: 1, admissionPreference: "prefer_free", mobility: "limited" }), 6);
    const codes = r.map((x) => x.code);
    expect(codes).toEqual(["area", "interests", "lighter", "family", "free"]);
    expect(r[0]).toEqual({ code: "area", areas: ["Trastevere", "Monti"], km: 2 });
    expect(r[1]).toEqual({ code: "interests", interests: ["museums", "history"] });
    expect(r.find((x) => x.code === "free")).toEqual({ code: "free", n: 1 });
  });
  it("no invented reasons: nothing matched → nothing said", () => {
    expect(explainDay({ dayIndex: 0, kind: "normal", stops: [] }, places, samplePrefs({ interests: [] }), 3)).toEqual([]);
  });
  it("travel and arrival days say so", () => {
    const r = explainDay({ dayIndex: 0, kind: "travel", stops: [{ kind: "transport", placeId: null, travelMode: null, travelMeters: null, role: "arrival", intercityTo: "Porto" }] }, places, samplePrefs(), 4);
    expect(r).toEqual([{ code: "travel", to: "Porto" }, { code: "arrival" }]);
  });
});

describe("budget (own numbers only)", () => {
  const e = (amount: number, paidBy: string | null, category: Expense["category"] = "food"): Expense => ({ id: String(Math.random()), amount, category, dayIndex: null, note: "", paidBy, createdAt: "" });
  it("splits the traveller's budget per day and per person", () => {
    const p = budgetPlan({ budgetTotal: 1000, travellers: 4, days: 3, budgetSplit: { food: 300, transport: null } });
    expect([p.total, p.perDay, p.perPerson, p.categories.food, p.categories.transport]).toEqual([1000, 333.33, 250, 300, undefined]);
    expect(budgetPlan({ budgetTotal: null, budgetPerPerson: 450.5, travellers: 2, days: 2 }).total).toBe(901);
    expect(budgetPlan({ budgetTotal: null, travellers: 2, days: 2 }).total).toBeNull();
  });
  it("spent, remaining, over budget and categories add up to the cent", () => {
    const plan = budgetPlan({ budgetTotal: 100, travellers: 2, days: 2 });
    const s = summarize([e(0.1, null), e(0.2, null), e(99.75, null, "transport")], plan, 2, []);
    expect([s.spent, s.remaining, s.over, s.byCategory.food, s.byCategory.transport]).toEqual([100.05, -0.05, true, 0.3, 99.75]);
  });
  it("who owes whom: equal shares, exact cents, minimal payments", () => {
    const people = [{ id: "A", name: "Ann" }, { id: "B", name: "Bob" }, { id: "C", name: "Cy" }];
    const plan = budgetPlan({ budgetTotal: null, travellers: 3, days: 2 });
    const s = summarize([e(90, "A"), e(30, "B"), e(10, "C")], plan, 3, people);
    // Shares: A 43.34 (takes the odd cent of the 10.00 split), B 43.33, C 43.33 → A paid 90, is owed 46.66.
    const paidToA = s.settlements.filter((x) => x.to === "A").reduce((a, x) => a + Math.round(x.amount * 100), 0);
    expect(paidToA).toBe(4666);
    expect(s.settlements.map((x) => [x.from, Math.round(x.amount * 100)])).toEqual([["C", 3333], ["B", 1333]]);
    expect(s.settlements.every((x) => x.to === "A")).toBe(true);
    expect(summarize([e(10, "A")], plan, 1, [people[0]]).settlements).toEqual([]);
  });
});

describe("downloads", () => {
  const trip: any = {
    id: "t1", title: "Rome & more <fun>", currency: "EUR",
    days: [
      { id: "d1", dayIndex: 0, date: "2027-05-10", title: "Old Town", stops: [
        { id: "s1", kind: "attraction", placeId: "p1", title: "Colosseum", lat: 41.89, lng: 12.49, startTime: "09:30", durationMin: 120, address: "Piazza del Colosseo, Roma", officialUrl: "https://colosseo.example/", logistics: null, intercity: null, mealType: null },
        { id: "s2", kind: "meal", placeId: null, mealType: "lunch", title: "Monti", lat: 41.895, lng: 12.494, startTime: "12:00", durationMin: 75, address: null, officialUrl: null, logistics: null, intercity: null },
        { id: "s3", kind: "attraction", placeId: "p2", title: "Late, long night; walk", lat: 41.9, lng: 12.5, startTime: "23:30", durationMin: 90, address: null, officialUrl: null, logistics: null, intercity: null, mealType: null },
      ] },
    ],
  };
  const label = (s: any) => s.title;
  const dayName = (d: any) => `Day ${d.dayIndex + 1} · ${d.title}`;
  it("KML: real places only, escaped, with a day route line", () => {
    const k = toKml(trip, label, dayName);
    expect(k).toContain("<name>Rome &amp; more &lt;fun&gt;</name>");
    expect(k).toContain("<coordinates>12.49,41.89,0</coordinates>");
    expect(k).not.toContain("Monti"); // generic "lunch near…" isn't a specific place
    expect((k.match(/<Placemark>/g) ?? []).length).toBe(3); // 2 places + route line
    expect(isMappable(trip.days[0].stops[1])).toBe(false);
  });
  it("ICS: CRLF lines ≤ 75 octets, time zone, escaping, midnight rollover", () => {
    const ics = toIcs(trip, label, { timezone: "Europe/Rome", detail: "stops", dayName, now: new Date("2026-11-28T10:00:00Z"), host: "example.org" });
    const lines = ics.split("\r\n");
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines.every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    expect(ics).toContain("DTSTART;TZID=Europe/Rome:20270510T093000");
    expect(ics).toContain("DTEND;TZID=Europe/Rome:20270510T113000");
    expect(ics).toContain("SUMMARY:Late\\, long night\; walk");
    expect(ics).toContain("DTEND;TZID=Europe/Rome:20270511T010000");
    expect(ics).toContain("UID:s1@example.org");
    expect(ics).toContain("GEO:41.890000;12.490000");
    expect((ics.match(/BEGIN:VEVENT/g) ?? []).length).toBe(3);
  });
  it("ICS 'one event per day' and unknown time zones fall back safely", () => {
    const ics = toIcs(trip, label, { timezone: "not a zone; X", detail: "days", dayName, now: new Date("2026-11-28T10:00:00Z") });
    expect(ics).toContain("DTSTART;VALUE=DATE:20270510");
    expect(ics).toContain("DTEND;VALUE=DATE:20270511");
    expect(ics).not.toContain("TZID");
    expect((ics.match(/BEGIN:VEVENT/g) ?? []).length).toBe(1);
  });
  it("long lines are folded without breaking characters", () => {
    const long = "SUMMARY:" + "Città ".repeat(30);
    const folded = foldLine(long);
    expect(folded.split("\r\n ").join("")).toBe(long);
    expect(folded.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
  });
});
