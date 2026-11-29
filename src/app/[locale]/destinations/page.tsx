import { setRequestLocale } from "next-intl/server";
import { permanentRedirect } from "@/i18n/navigation";

/**
 * Destinations and Explore are one section now: this address keeps working and goes to Explore
 * (permanent redirect, so bookmarks and search engines follow). Destination guides keep their URLs
 * (/destinations/[slug]).
 */
export default async function DestinationsIndex({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const sp = await searchParams;
  const continent = sp.continent && /^[a-z_]+$/.test(sp.continent) ? sp.continent : undefined;
  permanentRedirect({ href: continent ? { pathname: "/explore", query: { continent } } : "/explore", locale });
}
