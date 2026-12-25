import type { Metadata } from "next";
import { AuditHistoryPanel } from "@/components/audit-history-panel";

export const metadata: Metadata = {
  title: "Audit history — AgentMesh",
  description: "Trace AgentMesh Testnet audit entries back to the transactions that wrote them.",
};

export default function AuditPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-10">
      <header className="mb-8">
        <h1 className="text-2xl font-bold tracking-tight">Audit history</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-foreground-muted">
          Group AgentMesh manageData writes by transaction and audit namespace. This view
          reads public Stellar Testnet account data only and never signs a transaction.
        </p>
      </header>
      <AuditHistoryPanel />
    </div>
  );
}
