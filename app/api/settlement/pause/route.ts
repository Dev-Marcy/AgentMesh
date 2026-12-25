import { NextResponse } from "next/server";
import { BACKEND_URL } from "@/lib/backend";

export async function GET() {
  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}/settlement/pause`, {
      cache: "no-store",
    });
  } catch (error) {
    console.error("[settlement-pause] Could not reach backend", error);
    return NextResponse.json(
      { error: "settlement_pause_unavailable" },
      { status: 503 }
    );
  }

  if (!upstream.ok) {
    return NextResponse.json(
      { error: "settlement_pause_unavailable" },
      { status: upstream.status }
    );
  }

  return NextResponse.json(await upstream.json());
}
