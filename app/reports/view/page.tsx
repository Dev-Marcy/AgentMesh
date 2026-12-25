import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { ReportViewer } from "@/components/report-viewer";

export const metadata: Metadata = {
  title: "Report viewer — AgentMesh",
  description: "Open a saved, redacted AgentMesh task report in a read-only offline view.",
};

export default function ReportViewPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-8">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="sm">
          <Link href="/dashboard">
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Dashboard
          </Link>
        </Button>
        <Separator orientation="vertical" className="h-4" />
        <span className="font-mono text-xs text-foreground-dim">offline report viewer</span>
      </div>

      <header className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">Task report viewer</h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-foreground-muted">
          Review a completed AgentMesh run without network access. Reports are
          versioned and redacted at export; this view only reads the file you
          choose and cannot start work.
        </p>
      </header>

      <ReportViewer />
    </div>
  );
}
