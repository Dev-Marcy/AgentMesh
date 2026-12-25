"use client";

import { useRef, useState } from "react";
import { FileJson, ShieldCheck, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatTimestamp } from "@/lib/utils";
import { redactText } from "@/lib/redact";
import {
  MAX_REPORT_BYTES,
  parseTaskReport,
  type ReportParseError,
  type TaskReport,
} from "@/lib/reports/report";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
        {label}
      </dt>
      <dd className="mt-0.5 break-words font-mono text-xs text-foreground">{children}</dd>
    </div>
  );
}

export function ReportViewer() {
  const [report, setReport] = useState<TaskReport | null>(null);
  const [error, setError] = useState<ReportParseError | null>(null);
  const [status, setStatus] = useState("");
  const [pasteValue, setPasteValue] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function accept(text: string, name?: string) {
    const result = parseTaskReport(text);
    if (result.ok) {
      setReport(result.report);
      setError(null);
      setStatus(name ? `Opened ${name} in read-only mode.` : "Opened the report in read-only mode.");
    } else {
      setReport(null);
      setError(result.error);
      setStatus("");
    }
  }

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_REPORT_BYTES) {
      setReport(null);
      setError({
        code: "too_large",
        message: "The report is larger than the 1 MB import limit.",
      });
      setStatus("");
      return;
    }
    accept(await file.text(), file.name);
  }

  return (
    <div className="space-y-6">
      <div
        role="note"
        className="flex items-start gap-3 rounded-xl border border-gensyn/30 bg-gensyn-soft/40 px-4 py-3 text-sm text-foreground-muted"
      >
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-gensyn" aria-hidden />
        <p>
          Reports are opened locally in this browser tab. Imported data is
          read-only: it never starts, retries or authorizes a task, and it never
          calls the orchestrator.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <FileJson className="h-4 w-4 text-stellar" aria-hidden />
            Open a saved report
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={inputRef}
              id="report-file"
              type="file"
              accept="application/json,.json"
              aria-label="Choose report file"
              onChange={handleFile}
              className="sr-only"
            />
            <Button variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
              <Upload className="h-4 w-4" aria-hidden />
              Choose report file
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowPaste((current) => !current)}
              aria-expanded={showPaste}
              aria-controls="report-paste"
            >
              {showPaste ? "Hide paste box" : "Paste JSON instead"}
            </Button>
            <span className="font-mono text-[11px] text-foreground-dim">
              version 1 · max 1 MB
            </span>
          </div>

          {showPaste && (
            <div id="report-paste" className="space-y-2">
              <label
                htmlFor="report-paste-input"
                className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim"
              >
                Report JSON
              </label>
              <textarea
                id="report-paste-input"
                value={pasteValue}
                onChange={(event) => setPasteValue(event.target.value)}
                rows={8}
                spellCheck={false}
                className="w-full rounded-md border border-border bg-background/60 p-3 font-mono text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
                placeholder='{"schema":"agentmesh.task-report","version":1,…}'
              />
              <Button
                variant="subtle"
                size="sm"
                onClick={() => accept(pasteValue, "pasted report")}
                disabled={pasteValue.trim() === ""}
              >
                Open pasted report
              </Button>
            </div>
          )}

          <p role="status" aria-live="polite" className="font-mono text-[11px] text-foreground-dim">
            {status}
          </p>

          {error && (
            <div
              role="alert"
              className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
            >
              <p className="font-semibold">{error.message}</p>
              {error.issues && error.issues.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono text-[11px]">
                  {error.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {report && (
        <article aria-label="Imported task report" className="space-y-5">
          <div className="rounded-2xl border border-border bg-card p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold tracking-tight">
                {redactText(report.task.title, 200)}
              </h2>
              <Badge variant="outline">{report.task.status}</Badge>
              <Badge variant="info">{report.task.category}</Badge>
            </div>
            <p className="mt-1 font-mono text-[11px] text-foreground-dim">
              {report.task.id} · generated {formatTimestamp(report.generatedAt)} ·
              schema {report.schema} v{report.version}
            </p>

            <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="risk score">
                {report.decision.riskScore === null ? "—" : `${report.decision.riskScore} / 10`}
              </Field>
              <Field label="decision">{report.decision.outcome ?? "—"}</Field>
              <Field label="outcome">{report.outcome.status}</Field>
              <Field label="created">{formatTimestamp(report.task.createdAt)}</Field>
              <Field label="updated">{formatTimestamp(report.task.updatedAt)}</Field>
              <Field label="completed">
                {report.outcome.completedAt
                  ? formatTimestamp(report.outcome.completedAt)
                  : "—"}
              </Field>
            </dl>

            {report.decision.rationale && (
              <p className="mt-4 whitespace-pre-wrap break-words text-sm text-foreground-muted">
                {redactText(report.decision.rationale)}
              </p>
            )}

            {report.task.participants.length > 0 && (
              <p className="mt-3 font-mono text-[11px] text-foreground-dim">
                participants: {report.task.participants.map((p) => redactText(p, 80)).join(", ")}
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-border bg-card p-5">
            <h3 className="text-sm font-semibold">Outcome</h3>
            {report.outcome.summary && (
              <p className="mt-2 whitespace-pre-wrap break-words text-sm text-foreground-muted">
                {redactText(report.outcome.summary)}
              </p>
            )}
            {report.outcome.missing.length > 0 ? (
              <div className="mt-3">
                <p className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
                  Missing or unavailable fields
                </p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-warning">
                  {report.outcome.missing.map((item) => (
                    <li key={item}>{redactText(item, 240)}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="mt-2 text-xs text-foreground-dim">
                All expected fields are present for this run.
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-border bg-card p-5">
            <h3 className="text-sm font-semibold">Stellar Testnet receipt</h3>
            {report.receipt ? (
              <dl className="mt-3 grid gap-4 sm:grid-cols-2">
                <Field label="chain">{report.receipt.chain}</Field>
                <Field label="operation">{report.receipt.operationId ?? "—"}</Field>
                <Field label="tx hash">{report.receipt.txHash ?? "—"}</Field>
                <Field label="ledger">{report.receipt.ledger ?? "—"}</Field>
                <Field label="fee charged">{report.receipt.feeCharged ?? "—"}</Field>
                <Field label="explorer">
                  {report.receipt.explorerUrl
                    ? redactText(report.receipt.explorerUrl, 200)
                    : "—"}
                </Field>
              </dl>
            ) : (
              <p className="mt-2 text-xs text-foreground-dim">
                No receipt is available for this run.
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Coordination events</h3>
              <Badge variant="gensyn" className="font-mono text-[10px]">
                {report.events.length} events
              </Badge>
            </div>
            <ol className="mt-3 space-y-2">
              {report.events.map((event) => (
                <li
                  key={event.id}
                  className="rounded-lg border border-border bg-card-elevated/40 p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-foreground">
                      {event.type}
                    </span>
                    <Badge variant={event.layer === "system" ? "default" : event.layer}>
                      {event.layer}
                    </Badge>
                    <span className="font-mono text-[10px] text-foreground-dim">
                      {formatTimestamp(event.timestamp)}
                    </span>
                  </div>
                  {(event.fromAgent || event.toAgent || event.skill) && (
                    <p className="mt-1 font-mono text-[11px] text-foreground-dim">
                      {event.fromAgent ?? "—"} → {event.toAgent ?? "—"}
                      {event.skill ? ` · ${event.skill}()` : ""}
                    </p>
                  )}
                  {event.summary && (
                    <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-foreground-muted">
                      {redactText(event.summary, 400)}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </div>

          <div className="rounded-2xl border border-border bg-card p-5">
            <h3 className="text-sm font-semibold">Redaction</h3>
            <p className="mt-2 text-xs text-foreground-muted">
              {redactText(report.redaction.note, 300)}
            </p>
            <ul className="mt-2 list-disc space-y-0.5 pl-5 font-mono text-[11px] text-foreground-dim">
              {report.redaction.omitted.map((item) => (
                <li key={item}>{redactText(item, 120)}</li>
              ))}
            </ul>
          </div>
        </article>
      )}
    </div>
  );
}
