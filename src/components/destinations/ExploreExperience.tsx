"use client";

import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { GlobeExplorer, type GlobeDestination } from "./GlobeExplorer";
import { ExploreClient } from "./ExploreClient";
import type { DestinationCardData } from "@/lib/destinations";

const REGIONS = ["europe", "mena", "asia", "north_america", "south_america", "africa", "oceania"];

/**
 * Explore = the globe and the destination list together. The region buttons fly the globe to that
 * part of the world, show only its pins, and filter the list below (kept in the URL: ?continent=…).
 */
export function ExploreExperience({
  globe,
  cards,
  initial,
  title,
  eyebrow,
  lead,
}: {
  globe: GlobeDestination[];
  cards: DestinationCardData[];
  initial: { continent: string; style: string; q: string };
  title: string;
  eyebrow: string;
  lead: string;
}) {
  const t = useTranslations("explore");
  const [continent, setContinent] = useState(REGIONS.includes(initial.continent) ? initial.continent : "");
  const choose = useCallback((c: string) => {
    setContinent(c);
    try {
      const u = new URL(window.location.href);
      if (c) u.searchParams.set("continent", c);
      else u.searchParams.delete("continent");
      window.history.replaceState(window.history.state, "", u.toString());
    } catch {
      /* ignore */
    }
  }, []);
  const present = REGIONS.filter((r) => globe.some((d) => d.continent === r));
  return (
    <>
      <section className="explore-hero" aria-labelledby="explore-title">
        <GlobeExplorer
          destinations={globe}
          region={continent}
          intro={
            <>
              <span className="eyebrow">{eyebrow}</span>
              <h1 id="explore-title">{title}</h1>
              <p className="lead">{lead}</p>
              <div className="globe-regions" role="group" aria-label={t("regions")}>
                <button type="button" className="globe-region" aria-pressed={!continent} onClick={() => choose("")}>
                  {t("allRegions")}
                </button>
                {present.map((r) => (
                  <button key={r} type="button" className="globe-region" aria-pressed={continent === r} onClick={() => choose(r)}>
                    {t(`continents.${r}`)}
                  </button>
                ))}
              </div>
            </>
          }
        />
      </section>
      <section className="section section--tight" id="destinations">
        <div className="container">
          <ExploreClient destinations={cards} initial={initial} continent={continent} onContinentChange={choose} />
        </div>
      </section>
    </>
  );
}
