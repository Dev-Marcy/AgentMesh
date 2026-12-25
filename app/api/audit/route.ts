import { NextResponse } from "next/server";
import { StrKey } from "@stellar/stellar-sdk";
import { configuredExecutorAccount } from "@/lib/stellar/config";
import { HorizonAuditHistorySource, loadAuditHistory } from "@/lib/stellar/audit-history";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const account = configuredExecutorAccount();

  if (!account) {
    return NextResponse.json(
      {
        error: "executor_account_not_configured",
        message:
          "Set STELLAR_EXECUTOR_ACCOUNT to the executor public G-address to browse its audit history.",
      },
      { status: 400 }
    );
  }

  if (!StrKey.isValidEd25519PublicKey(account)) {
    return NextResponse.json(
      {
        error: "invalid_account",
        message: "The executor account must be a valid Stellar public G-address.",
      },
      { status: 400 }
    );
  }

  const cursor = url.searchParams.get("cursor");
  const auditKey = url.searchParams.get("auditKey");
  const limitParam = Number.parseInt(url.searchParams.get("limit") ?? "", 10);

  try {
    const page = await loadAuditHistory(new HorizonAuditHistorySource(), account, {
      cursor,
      auditKey,
      limit: Number.isFinite(limitParam) ? limitParam : undefined,
    });
    return NextResponse.json(page, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[audit] Horizon audit history failed", error);
    return NextResponse.json(
      {
        state: "unavailable",
        account,
        groups: [],
        nextCursor: null,
        message: "Horizon is temporarily unavailable. This view only reads public account data.",
      },
      { status: 503 }
    );
  }
}
