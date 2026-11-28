"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Icon } from "@/components/ui/Icon";

/** Take the plan with you: printable PDF, map file, calendar. */
export function ExportLinks({ tripId }: { tripId: string }) {
  const t = useTranslations("export");
  const locale = useLocale();
  const api = (q: string) => `/api/trips/${tripId}/export?${q}&locale=${locale}`;
  return (
    <details className="plan-card export-links">
      <summary className="plan-card__title"><Icon name="external" />{t("title")}</summary>
      <ul className="stack" style={{ gap: 10, listStyle: "none", padding: 0, margin: "8px 0 0" }}>
        <li>
          <Link href={`/trips/${tripId}/print`} className="btn btn--sm"><Icon name="copy" />{t("pdf")}</Link>
          <p className="small muted">{t("pdfHint")}</p>
        </li>
        <li>
          <a href={api("format=kml")} className="btn btn--sm" download><Icon name="map" />{t("kml")}</a>
          <p className="small muted">{t("kmlHint")}</p>
        </li>
        <li>
          <span className="cluster" style={{ gap: 6 }}>
            <a href={api("format=ics")} className="btn btn--sm" download><Icon name="calendar" />{t("ics")}</a>
            <a href={api("format=ics&detail=days")} className="btn btn--sm btn--ghost" download>{t("icsDays")}</a>
          </span>
          <p className="small muted">{t("icsHint")}</p>
        </li>
      </ul>
    </details>
  );
}
