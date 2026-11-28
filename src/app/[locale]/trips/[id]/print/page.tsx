import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { eq } from "drizzle-orm";
import { requireUser } from "@/lib/auth/guards";
import { getTrip } from "@/lib/trips";
import { getDb, schema } from "@/db";
import { stopLabel } from "@/lib/itinerary/labels";
import { formatDate, formatDuration, formatTime } from "@/lib/format";
import { Link } from "@/i18n/navigation";
import { Logo } from "@/components/layout/Logo";
import { PrintButton } from "@/components/itinerary/PrintButton";
import { WhyThisPlan } from "@/components/itinerary/WhyThisPlan";

export async function generateMetadata({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "export" });
  return { title: t("printTitle"), robots: { index: false, follow: false } };
}

/** The whole plan on one page, laid out for printing or "Save as PDF". */
export default async function TripPrintPage({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const user = await requireUser(`/trips/${id}/print`);
  const trip = await getTrip(id, user.id);
  if (!trip) notFound();
  const db = await getDb();
  const [up] = await db.select({ timeFormat: schema.userPreferences.timeFormat }).from(schema.userPreferences).where(eq(schema.userPreferences.userId, user.id));
  const timeFormat = up?.timeFormat ?? "auto";
  const t = await getTranslations("export");
  const ti = await getTranslations("itinerary");
  const tl = await getTranslations("logistics");
  const label = (s: (typeof trip.days)[number]["stops"][number], ds: (typeof trip.days)[number]["stops"]) => stopLabel(s, ds, ti as never, tl as never, locale, timeFormat);
  const prefs = trip.preferences;
  const travellers = trip.adults + trip.children;
  return (
    <main className="print-page section">
      <div className="container container--narrow stack" style={{ gap: 20 }}>
        <div className="cluster no-print" style={{ justifyContent: "space-between" }}>
          <Link href={`/trips/${trip.id}`} className="back-link">{t("back")}</Link>
          <PrintButton label={t("printNow")} />
        </div>
        <p className="small muted no-print">{t("printHelp")}</p>
        <header className="print-head">
          <Logo kind="horizontal" variant="light" height={44} alt="TriPlan" />
          <h1>{trip.title}</h1>
          <p className="muted">
            {trip.destinationName}
            {trip.startDate ? ` · ${formatDate(trip.startDate, locale)}${trip.endDate && trip.endDate !== trip.startDate ? ` – ${formatDate(trip.endDate, locale)}` : ""}` : ""}
            {` · ${t("travellers", { n: travellers })}`}
          </p>
          {prefs.accommodation?.status === "booked" && prefs.accommodation.name ? <p className="small">{t("stay")}: {prefs.accommodation.name}{prefs.accommodation.address ? `, ${prefs.accommodation.address}` : ""}</p> : null}
        </header>
        {trip.days.map((d) => (
          <section key={d.id} className="print-day">
            <h2>
              {ti("dayN", { n: d.dayIndex + 1 })}
              {d.date ? ` · ${formatDate(d.date, locale, { weekday: "long", day: "numeric", month: "long" })}` : ""}
            </h2>
            <p className="muted small">{d.title}</p>
            <WhyThisPlan reasons={d.why} asList />
            <ol className="print-stops">
              {d.stops.map((s) => (
                <li key={s.id}>
                  <span className="print-time">{s.startTime ? formatTime(s.startTime, locale, timeFormat) : ""}</span>
                  <span>
                    <strong>{label(s, d.stops)}</strong>
                    <span className="muted small"> · {formatDuration(s.durationMin, locale)}</span>
                    {s.address ? <span className="small"><br />{s.address}</span> : null}
                    {s.officialUrl ? <span className="small print-url"><br />{s.officialUrl}</span> : null}
                    {s.travelMinutes ? <span className="small muted"><br />→ {t(`modes.${s.travelMode ?? "transit"}`)} · {formatDuration(s.travelMinutes, locale)} ({t("estimate")})</span> : null}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        ))}
        <p className="small muted">{t("footer")}</p>
      </div>
    </main>
  );
}
