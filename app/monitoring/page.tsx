import { Wallet } from "lucide-react";
import { MonitoringPanel } from "@/components/monitoring-panel";
import { Badge } from "@/components/ui/badge";

export default function MonitoringPage() {
  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-12">
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="mb-1.5 flex items-center gap-2">
            <Wallet className="h-5 w-5 text-stellar" />
            <h1 className="text-2xl font-bold tracking-tight">Wallet monitoring</h1>
          </div>
          <p className="max-w-xl text-sm text-foreground-muted">
            Inspect public Stellar Testnet account payments and effects alongside
            agent findings. Reads come from Horizon and never use the executor key.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Badge variant="stellar">Stellar-sourced</Badge>
          <Badge variant="outline">Testnet only</Badge>
        </div>
      </div>

      <MonitoringPanel />
    </div>
  );
}
