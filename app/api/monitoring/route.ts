import { NextResponse } from "next/server";
import {
  ActivityError,
  fetchAccountActivity,
  type ActivityCursors,
  type ActivityPromptSource,
} from "@/lib/stellar/activity";

const VALID_SOURCES = new Set<ActivityPromptSource>(["payments", "effects", "all"]);

function parseInteger(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const account = (searchParams.get("account") ?? "").trim();
  const sourceParam = (searchParams.get("source") ?? "all") as ActivityPromptSource;

  if (!VALID_SOURCES.has(sourceParam)) {
    return NextResponse.json(
      {
        error: "invalid_source",
        message: "source must be payments, effects, or all.",
      },
      { status: 400 }
    );
  }

  const cursors: ActivityCursors = {};
  const paymentsCursor = searchParams.get("paymentsCursor");
  const effectsCursor = searchParams.get("effectsCursor");
  if (paymentsCursor) cursors.payments = paymentsCursor;
  if (effectsCursor) cursors.effects = effectsCursor;

  const cursorParam = searchParams.get("cursor") ?? undefined;
  const cursor =
    cursorParam ?? (Object.keys(cursors).length > 0 ? cursors : undefined);

  try {
    const result = await fetchAccountActivity({
      account,
      source: sourceParam,
      cursor,
      limit: parseInteger(searchParams.get("limit")),
      maxPages: parseInteger(searchParams.get("maxPages")),
    });
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ActivityError) {
      const status =
        error.code === "invalid_account" || error.code === "invalid_network"
          ? 400
          : error.code === "rate_limited"
            ? 429
            : 502;
      const headers: Record<string, string> = {};
      if (error.retryAfterSeconds !== undefined) {
        headers["Retry-After"] = String(error.retryAfterSeconds);
      }
      return NextResponse.json(
        {
          error: error.code,
          message: error.message,
          retryAfterSeconds: error.retryAfterSeconds,
        },
        { status, headers }
      );
    }
    console.error("[monitoring] Account activity read failed", error);
    return NextResponse.json(
      {
        error: "unavailable",
        message: "Could not load Stellar Testnet account activity.",
      },
      { status: 502 }
    );
  }
}
