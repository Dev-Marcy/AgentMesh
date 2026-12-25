"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buildTaskReport, serializeTaskReport } from "@/lib/reports/report";
import type { CoordinationEvent, ExecutionResult, Task } from "@/lib/types";

/** Exports the current run as a redacted, versioned report file. */
export function ReportExportButton({
  task,
  events,
  execution,
}: {
  task: Task;
  events: CoordinationEvent[];
  execution: ExecutionResult | null;
}) {
  const [error, setError] = useState<string | null>(null);

  function handleExport() {
    try {
      const report = buildTaskReport({ task, events, execution });
      const blob = new Blob([serializeTaskReport(report)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const stamp = report.generatedAt.replace(/[:.]/g, "-");
      const safeId = task.id.replace(/[^a-z0-9_-]+/gi, "-");
      const link = document.createElement("a");
      link.href = url;
      link.download = `agentmesh-report-${safeId}-${stamp}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setError(null);
    } catch {
      setError("The report could not be generated.");
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <Button variant="outline" size="sm" onClick={handleExport}>
        <Download className="h-4 w-4" aria-hidden />
        Export report
      </Button>
      <span role="status" aria-live="polite" className="font-mono text-[10px] text-danger">
        {error ?? ""}
      </span>
    </span>
  );
}
