import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { getDb, schema } from "@/db";
import { getCurrentUser } from "@/lib/auth/session";
import { getTrip } from "@/lib/trips";
import { stopLabel } from "@/lib/itinerary/labels";
import { toIcs, toKml } from "@/lib/trip-export";
import { LOCALES } from "@/config/locales";

export const dynamic = "force-dynamic";

/** Trip downloads for the trip's owner: ?format=kml (map) or ?format=ics (calendar; &detail=days for one event per day). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  const trip = await getTrip(id, user.id); // null for someone else's trip
  if (!trip) return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const format = url.searchParams.get("format");
  if (format !== "kml" && format !== "ics") return new Response("Unknown format", { status: 400 });
  const lang = url.searchParams.get("locale");
  const locale = (LOCALES as readonly string[]).includes(lang ?? "") ? (lang as string) : "en";
  const ti = await getTranslations({ locale, namespace: "itinerary" });
  const tl = await getTranslations({ locale, namespace: "logistics" });
  const label = (s: Parameters<typeof stopLabel>[0], ds: Parameters<typeof stopLabel>[1]) => stopLabel(s, ds, ti as never, tl as never, locale, "24h");
  const dayName = (d: (typeof trip.days)[number]) => `${ti("dayN", { n: d.dayIndex + 1 })} · ${d.title}`;
  const file = (trip.title.normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "trip").slice(0, 60);
  const headers = (type: string, ext: string) => ({
    "content-type": `${type}; charset=utf-8`,
    "content-disposition": `attachment; filename="${file}.${ext}"`,
    "cache-control": "private, no-store",
  });
  if (format === "kml") return new Response(toKml(trip, label, dayName), { headers: headers("application/vnd.google-earth.kml+xml", "kml") });

  let timezone: string | null = null;
  if (trip.destinationId) {
    const db = await getDb();
    const [c] = await db.select({ tz: schema.cities.timezone }).from(schema.destinations).innerJoin(schema.cities, eq(schema.cities.id, schema.destinations.cityId)).where(eq(schema.destinations.id, trip.destinationId));
    timezone = c?.tz ?? null;
  }
  const detail = url.searchParams.get("detail") === "days" ? "days" : "stops";
  return new Response(toIcs(trip, label, { timezone, detail, dayName, host: url.host || "triplan" }), { headers: headers("text/calendar", "ics") });
}
