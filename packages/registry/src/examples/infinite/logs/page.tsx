import type { SearchParams as RawSearchParams } from "nuqs";
import { Client } from "./client";
import { searchParamsCache } from "./schema";

/** The log viewer over Tinybird. The providers come from `app/example/layout.tsx`. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const search = await searchParamsCache.parse(searchParams);
  return <Client initialState={search} />;
}
