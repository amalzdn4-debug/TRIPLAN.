/**
 * Trip downloads (pure, unit-tested):
 *  • KML — opens in Google My Maps (Import) and map apps that read KML (e.g. Organic Maps, which also works offline).
 *  • ICS — calendar file (Google Calendar, Apple Calendar, Outlook).
 * Only the trip's own stops are exported; generic meal blocks ("lunch near …") are left off the map
 * because they are not a specific place.
 */
import type { StopView, TripView } from "@/lib/trips";

export type Labeler = (s: StopView, dayStops: StopView[]) => string;

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A stop that is a real, specific point (a sight, the accommodation, a station, a custom stop). */
export function isMappable(s: StopView): boolean {
  if (s.lat == null || s.lng == null) return false;
  if ((s.kind === "meal" || s.kind === "break") && !s.placeId) return false;
  return true;
}

export function toKml(trip: TripView, label: Labeler, dayName: (d: TripView["days"][number]) => string): string {
  const folders = trip.days.map((d) => {
    const pts = d.stops.filter(isMappable);
    const marks = pts
      .map((s, i) => {
        const name = `${i + 1}. ${s.startTime ? `${s.startTime} ` : ""}${label(s, d.stops)}`;
        const desc = [s.address, s.officialUrl].filter(Boolean).join("\n");
        return `      <Placemark><name>${xml(name)}</name>${desc ? `<description>${xml(desc)}</description>` : ""}<Point><coordinates>${s.lng},${s.lat},0</coordinates></Point></Placemark>`;
      })
      .join("\n");
    const line = pts.length > 1 ? `\n      <Placemark><name>${xml(dayName(d))}</name><LineString><tessellate>1</tessellate><coordinates>${pts.map((s) => `${s.lng},${s.lat},0`).join(" ")}</coordinates></LineString></Placemark>` : "";
    return `    <Folder><name>${xml(dayName(d))}</name>\n${marks}${line}\n    </Folder>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>${xml(trip.title)}</name>\n${folders.join("\n")}\n  </Document>\n</kml>\n`;
}

/* ───── ICS (RFC 5545) ───── */

const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Lines longer than 75 octets are folded (continuation lines start with a space). */
export function foldLine(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let curBytes = 0;
  for (const ch of line) {
    const b = new TextEncoder().encode(ch).length;
    const limit = out.length === 0 ? 75 : 74;
    if (curBytes + b > limit) {
      out.push(cur);
      cur = "";
      curBytes = 0;
    }
    cur += ch;
    curBytes += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}

function addMinutes(date: string, hhmm: string, minutes: number): { date: string; time: string } {
  const [h, m] = hhmm.split(":").map(Number);
  const total = h * 60 + m + minutes;
  const dayShift = Math.floor(total / 1440);
  const t = ((total % 1440) + 1440) % 1440;
  const d = new Date(Date.parse(`${date}T00:00:00Z`) + dayShift * 86_400_000).toISOString().slice(0, 10);
  return { date: d, time: `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}` };
}
const icsDateTime = (date: string, time: string) => `${date.replace(/-/g, "")}T${time.replace(":", "")}00`;

export function toIcs(
  trip: TripView,
  label: Labeler,
  opts: { timezone: string | null; detail: "stops" | "days"; dayName: (d: TripView["days"][number]) => string; now?: Date; host?: string },
): string {
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const host = opts.host ?? "triplan";
  const tz = opts.timezone && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(opts.timezone) ? opts.timezone : null;
  const when = (date: string, time: string) => (tz ? `;TZID=${tz}:${icsDateTime(date, time)}` : `:${icsDateTime(date, time)}`);
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//TriPlan//Trip plan//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsText(trip.title)}`];
  if (tz) lines.push(`X-WR-TIMEZONE:${tz}`);
  for (const d of trip.days) {
    if (!d.date) continue;
    if (opts.detail === "days") {
      const next = addMinutes(d.date, "00:00", 1440).date.replace(/-/g, "");
      const desc = d.stops.map((s) => `${s.startTime ?? ""} ${label(s, d.stops)}`.trim()).join("\n");
      lines.push("BEGIN:VEVENT", `UID:${d.id}@${host}`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${d.date.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${next}`, `SUMMARY:${icsText(opts.dayName(d))}`, `DESCRIPTION:${icsText(desc)}`, "TRANSP:TRANSPARENT", "END:VEVENT");
      continue;
    }
    for (const s of d.stops) {
      if (!s.startTime) continue;
      const end = addMinutes(d.date, s.startTime, Math.max(5, s.durationMin));
      const loc = s.address || (s.lat != null && s.lng != null && isMappable(s) ? s.title : "");
      lines.push("BEGIN:VEVENT", `UID:${s.id}@${host}`, `DTSTAMP:${stamp}`, `DTSTART${when(d.date, s.startTime)}`, `DTEND${when(end.date, end.time)}`, `SUMMARY:${icsText(label(s, d.stops))}`);
      if (loc) lines.push(`LOCATION:${icsText(loc)}`);
      if (s.lat != null && s.lng != null && isMappable(s)) lines.push(`GEO:${s.lat.toFixed(6)};${s.lng.toFixed(6)}`);
      if (s.officialUrl) lines.push(`URL:${s.officialUrl}`);
      lines.push("END:VEVENT");
    }
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
