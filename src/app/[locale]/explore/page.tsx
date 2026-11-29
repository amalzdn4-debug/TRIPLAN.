import { getTranslations, setRequestLocale } from "next-intl/server";
import { ExploreExperience } from "@/components/destinations/ExploreExperience";
import { getDestinationCards } from "@/lib/destinations";
import { countryName } from "@/lib/format";
import { pageMetadata } from "@/lib/seo";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "explore" });
  return pageMetadata({ locale, path: "/explore", title: t("title"), description: t("lead") });
}

/** Explore: the interactive globe (with region filters) and the full list of destinations with filters. */
export default async function ExplorePage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const sp = await searchParams;
  const t = await getTranslations("explore");
  const destinations = await getDestinationCards(locale);
  const globe = destinations.map((d) => ({
    slug: d.slug,
    city: d.city,
    country: countryName(d.countryCode, locale),
    continent: d.continent,
    lat: d.lat,
    lng: d.lng,
    summary: d.summary.length > 180 ? `${d.summary.slice(0, 177).trimEnd()}…` : d.summary,
    popularity: d.popularity,
    featured: d.featured,
    image: d.image ? { url: d.image.url, alt: d.image.alt, fallbacks: d.image.fallbacks?.slice(0, 3) } : null,
  }));
  return (
    <ExploreExperience
      globe={globe}
      cards={destinations}
      initial={{ continent: sp.continent ?? "", style: sp.style ?? "", q: sp.q ?? "" }}
      eyebrow={t("eyebrow")}
      title={t("title")}
      lead={t("lead")}
    />
  );
}
