import { NextResponse } from "next/server";
import { discoverRegistry } from "@/lib/stellar/registry";

/** `?account=G...` re-reads one configured account; other accounts are refused. */
export async function GET(request: Request) {
  const only = new URL(request.url).searchParams.get("account") ?? undefined;
  const result = await discoverRegistry({ only });
  if (!result) {
    return NextResponse.json({ error: "account_not_configured" }, { status: 404 });
  }
  return NextResponse.json(result, {
    status: result.discovery.status === "failed" ? 503 : 200,
  });
}
