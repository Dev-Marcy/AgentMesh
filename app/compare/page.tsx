import { CompareClient } from "./compare-client";

export default async function ComparePage({
  searchParams,
}: {
  searchParams: Promise<{ a?: string | string[]; b?: string | string[] }>;
}) {
  const params = await searchParams;
  const leftId = typeof params.a === "string" ? params.a : "";
  const rightId = typeof params.b === "string" ? params.b : "";

  return <CompareClient leftId={leftId} rightId={rightId} />;
}
