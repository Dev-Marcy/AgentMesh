import { Orbit } from "lucide-react";
import { AgentDirectory } from "@/components/agent-directory";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { discoverRegistry } from "@/lib/stellar/registry";

// Prerendering would freeze one discovery result, including an outage, into the page.
export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  const registry = await discoverRegistry();

  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-12">
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="mb-1.5 flex items-center gap-2">
            <Orbit className="h-5 w-5 text-stellar" />
            <h1 className="text-2xl font-bold tracking-tight">Stellar agent registry</h1>
          </div>
          <p className="max-w-xl text-sm text-foreground-muted">
            Every agent is a funded Stellar Testnet account. Horizon reads its
            role, capabilities, skills, price, and AXL peer ID from account data.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Badge variant="outline">Built for Stellar Meridian 2026</Badge>
        </div>
      </div>

      <Separator className="mb-8" />

      <div className="mb-8 rounded-xl border border-stellar/30 bg-stellar-soft/30 p-4">
        <div className="mb-1.5 font-mono text-xs uppercase tracking-wider text-stellar">
          How discovery works
        </div>
        <p className="text-xs leading-relaxed text-foreground-muted">
          The orchestrator loads each configured <code className="text-foreground">G...</code>{" "}
          account through Horizon and decodes <code className="text-foreground">manageData</code>{" "}
          entries. <code className="text-foreground">agent.role</code>,{" "}
          <code className="text-foreground">agent.capabilities</code>, and{" "}
          <code className="text-foreground">axl.peer_id</code> drive routing and
          authorization directly on Stellar Testnet.
        </p>
      </div>

      <AgentDirectory initial={registry} />

      <div className="mt-10 rounded-xl border border-border bg-card p-5">
        <div className="mb-4 font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
          Stellar account data schema
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border">
                <th className="py-2 pr-6 text-left font-mono text-foreground-muted">key</th>
                <th className="py-2 pr-6 text-left font-mono text-foreground-muted">example</th>
                <th className="py-2 text-left font-mono text-foreground-muted">purpose</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {[
                ["agent.name", "research-alpha", "human-readable agent identity"],
                ["agent.capabilities", "research,analysis", "capability routing"],
                ["agent.role", "executor", "authorization gate"],
                ["agent.skills", "execute_intent", "registered A2A skills"],
                ["axl.peer_id", "d4ce9a1c…", "encrypted mesh destination"],
                ["agent.price", "0.25", "USDC-denominated task price"],
                ["agent.attestation", "sha256…", "testnet identity attestation"],
              ].map(([key, value, purpose]) => (
                <tr key={key}>
                  <td className="py-2 pr-6 font-mono text-stellar">{key}</td>
                  <td className="py-2 pr-6 font-mono text-foreground-muted">{value}</td>
                  <td className="py-2 text-foreground-dim">{purpose}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
