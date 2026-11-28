"use client";

import { useLocale, useTranslations } from "next-intl";
import { Icon } from "@/components/ui/Icon";
import type { DayReason } from "@/lib/itinerary/explain";

/** "Why this plan": the day's reasons, in the visitor's language. */
export function WhyThisPlan({ reasons, asList = false }: { reasons: DayReason[]; asList?: boolean }) {
  const t = useTranslations("itinerary.why");
  const tp = useTranslations("planner");
  const locale = useLocale();
  if (!reasons.length) return null;
  const list = (items: string[]) => new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(items);
  const line = (r: DayReason) => {
    switch (r.code) {
      case "area":
        return r.areas.length && r.km != null
          ? t("areaKm", { areas: list(r.areas), km: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(r.km) })
          : r.areas.length
            ? t("area", { areas: list(r.areas) })
            : t("km", { km: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(r.km ?? 0) });
      case "interests":
        return t("interests", { list: list(r.interests.map((i) => tp(`interestOptions.${i}`))) });
      case "travel":
        return t("travel", { place: r.to });
      case "dayTrip":
        return t("dayTrip", { place: r.to });
      case "free":
        return t("free", { n: r.n });
      default:
        return t(r.code);
    }
  };
  if (asList)
    return (
      <div className="why-plan why-plan--list">
        <p className="small"><strong>{t("title")}</strong></p>
        <ul>{reasons.map((r, i) => <li key={i}>{line(r)}</li>)}</ul>
      </div>
    );
  return (
    <details className="why-plan">
      <summary><Icon name="info" className="inline-icon" /> {t("title")}</summary>
      <ul>
        {reasons.map((r, i) => <li key={i}>{line(r)}</li>)}
      </ul>
    </details>
  );
}
