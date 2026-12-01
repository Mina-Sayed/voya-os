import type { Metadata } from "next";
import { parseStaySearchCriteria, toStaySearchParams } from "@/features/stay/stay-search-criteria";
import { stayDemoModeEnabled } from "@/features/stay/stay-demo-mode";
import { StayLiveSearchPage, StaySearchExamplesPage, demoMetadata, metadata as liveMetadata } from "@/features/stay/stay-search-page";
import { searchVoyaStayPublicListings } from "@/lib/stay/public-catalog";

type SearchPageProps = Readonly<{
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}>;

export async function generateMetadata(): Promise<Metadata> {
  return stayDemoModeEnabled(process.env) ? demoMetadata : liveMetadata;
}

export default async function StaySearchPage({ searchParams }: SearchPageProps) {
  const params = toStaySearchParams(await searchParams);
  const criteria = parseStaySearchCriteria(params);
  const after = params.get("after");
  if (!criteria || (after !== null && (after.length > 80 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(after)))) {
    return <StayLiveSearchPage criteria={{ destination: null, checkIn: null, checkOut: null, guests: null, bedrooms: null }} invalidSearch listings={[]} />;
  }
  const result = await searchVoyaStayPublicListings(criteria, after);
  if (result && !after && result.listings.length === 0 && stayDemoModeEnabled(process.env)) return <StaySearchExamplesPage />;
  return <StayLiveSearchPage
    after={after}
    criteria={criteria}
    listings={result?.listings ?? []}
    nextCursor={result?.nextCursor}
    unavailable={result === null}
  />;
}
