/**
 * Stop titles in the traveller's language, shared by the trip page, the printable plan and the
 * calendar/map downloads (so they always say the same thing).
 */
import { formatTime } from "@/lib/format";
import type { StopView } from "@/lib/trips";

type T = (key: string, values?: Record<string, string | number>) => string;

export function logisticsLabel(s: StopView, dayStops: StopView[], tl: T, locale: string, timeFormat: "auto" | "12h" | "24h" = "auto"): string {
  const l = s.logistics!;
  const place = l.booked && s.title ? s.title : tl("yourStay");
  const idx = dayStops.indexOf(s);
  switch (l.role) {
    case "day_start":
      return tl("leave", { place });
    case "day_end":
      return tl("backAt", { place });
    case "check_in": {
      // Bags left at the accommodation earlier the same day are collected at check-in.
      const droppedHere = dayStops.slice(0, idx).some((x) => x.logistics?.role === "luggage_drop" && x.kind === "accommodation" && x.lat != null && x.lat === s.lat);
      return droppedHere ? tl("collectAndCheckIn", { place }) : tl("checkIn", { place });
    }
    case "check_out":
      return tl("checkOut", { place });
    case "luggage_drop":
      return tl("dropBags");
    case "luggage_pickup":
      return tl("collectBags");
    case "arrival":
    case "station_arrival":
    case "arrival_point":
      return tl("arriveAt", { place: s.title || tl("yourStay") });
    case "departure_point":
      return l.fixedLeg?.label ? tl("takeFrom", { service: l.fixedLeg.label, place: s.title }) : tl("headTo", { place: s.title });
    case "departure":
      return l.deadline ? tl("beAtBy", { place: s.title, time: formatTime(l.deadline, locale, timeFormat) }) : tl("arriveAt", { place: s.title });
    default:
      return s.title;
  }
}

/** ti = "itinerary" translations, tl = "logistics" translations. */
export function stopLabel(s: StopView, dayStops: StopView[], ti: T, tl: T, locale: string, timeFormat: "auto" | "12h" | "24h" = "auto"): string {
  if (s.logistics) return logisticsLabel(s, dayStops, tl, locale, timeFormat);
  if ((s.kind === "meal" || s.kind === "break") && s.mealType && !s.placeId) return s.title ? ti("mealNear", { meal: ti(`meals.${s.mealType}`), place: s.title }) : ti(`meals.${s.mealType}`);
  if (s.kind === "meal" && s.mealType) return `${ti(`meals.${s.mealType}`)} · ${s.title}`;
  if (s.kind === "break" && !s.mealType) return s.title ? ti("freeTimeNear", { place: s.title }) : ti("freeTime");
  if (s.kind === "transport" && s.intercity) return ti("journeyTo", { place: s.intercity.to });
  return s.title;
}
