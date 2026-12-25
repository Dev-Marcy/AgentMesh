"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { motion } from "framer-motion";
import { nanoid } from "nanoid";
import {
  ArrowRight,
  Cpu,
  Download,
  FileSearch,
  Loader2,
  Save,
  Shield,
  Shuffle,
  Trash2,
  TrendingUp,
  Upload,
  Wallet,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Textarea, Label } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { openTaskSync } from "@/lib/tasks/sync";
import { cn } from "@/lib/utils";
import { DraftError, draftStore } from "@/lib/drafts";
import { TaskCategorySchema } from "@/lib/types";
import type { TaskCategory, TaskCreateInput } from "@/lib/types";

const CATEGORIES: { value: TaskCategory; label: string; description: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  {
    value: "research",
    label: "Research",
    description: "Gather context and summarize findings",
    Icon: FileSearch,
  },
  {
    value: "risk-analysis",
    label: "Risk Analysis",
    description: "Evaluate and score an opportunity or action",
    Icon: Shield,
  },
  {
    value: "wallet-monitoring",
    label: "Wallet Monitoring",
    description: "Watch an address for onchain activity",
    Icon: Wallet,
  },
  {
    value: "execution-request",
    label: "Execution Request",
    description: "Research → risk → execute onchain if approved",
    Icon: TrendingUp,
  },
];

const EXAMPLE_TASKS: TaskCreateInput[] = [
  {
    category: "research",
    title: "Research fee and reserve requirements for an XLM payment",
    prompt: "Explain how transaction fees and minimum balances affect the configured Stellar Testnet payment. Identify the account information the evaluator needs before approving it.",
  },
  {
    category: "research",
    title: "Explain how to verify an XLM payment receipt",
    prompt: "Outline how to verify the configured Stellar Testnet payment in Horizon. Explain how the transaction hash, ledger number, and audit entries can be matched to the task.",
  },
  {
    category: "risk-analysis",
    title: "Review a recipient for a Testnet transfer",
    prompt: "Evaluate the configured XLM payment on Stellar Testnet. Identify the implications of an unfunded recipient, a wrong network, and an incorrect destination. State the conditions for approval.",
  },
  {
    category: "risk-analysis",
    title: "Evaluate duplicate payment risk",
    prompt: "Consider a scenario where the configured Testnet XLM payment was submitted but Horizon timed out before returning a receipt. Explain what to verify before a retry and assess whether a second submission is appropriate.",
  },
  {
    category: "wallet-monitoring",
    title: "Prepare a Testnet wallet activity checklist",
    prompt: "List the events to watch on the configured recipient account before a Stellar Testnet payment. Cover recent payments and account funding. Identify which observations require a live Horizon lookup.",
  },
  {
    category: "wallet-monitoring",
    title: "Review executor wallet readiness signals",
    prompt: "Describe the balance, reserve headroom, and transaction history signals that would affect readiness for the configured Stellar Testnet payment. Flag any checks that require live account data.",
  },
  {
    category: "execution-request",
    title: "Run an approved Stellar Testnet payment",
    prompt: "Evaluate the configured XLM transfer to the configured Stellar Testnet recipient. If the evaluator approves, submit the payment with its audit digest and surface the transaction hash and confirmed ledger.",
  },
  {
    category: "execution-request",
    title: "Test payment and audit settlement together",
    prompt: "Review the configured Stellar Testnet payment. If approved, use the signed transaction to settle the native XLM payment and record the execution digest, risk decision, and participant digest together.",
  },
];

export default function DashboardPage() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [category, setCategory] = useState<TaskCategory>("execution-request");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastExample = useRef<TaskCreateInput | null>(null);
  const [drafts, setDrafts] = useState<{ name: string; updatedAt: string; size: number }[]>([]);
  const [draftName, setDraftName] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const draftFileRef = useRef<HTMLInputElement>(null);

  // Drafts live in localStorage (external to React), so they are loaded into
  // state on mount. Intentionally syncs external storage state once.
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDrafts(draftStore.list());
    } catch {
      // Storage disabled: drafts are unavailable this session.
    }
  }, []);

  // Request key per submitted payload. Entries are kept after success too, so a
  // second click before navigation finishes resolves to the same task. Leaving
  // the page unmounts this, so returning to submit the same task gets a new key.
  const requestKeys = useRef(new Map<string, string>());

  function handleRandomExample() {
    const choices = EXAMPLE_TASKS.filter((example) => example !== lastExample.current);
    const example = choices[Math.floor(Math.random() * choices.length)];
    lastExample.current = example;
    setTitle(example.title);
    setCategory(example.category);
    setPrompt(example.prompt);
    setError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const body = JSON.stringify({ title, prompt, category });
    const requestKey = requestKeys.current.get(body) ?? nanoid();
    requestKeys.current.set(body, requestKey);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey },
        body,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Request failed");
      }
      const { task } = await res.json();
      const sync = openTaskSync();
      sync.announce(task.id, task.revision);
      sync.close();
      router.push(`/tasks/${task.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveDraft() {
    setDraftError(null);
    try {
      draftStore.save({ name: draftName, title, prompt, category });
      setDrafts(draftStore.list());
    } catch (err) {
      setDraftError(err instanceof DraftError ? err.message : "Failed to save draft");
    }
  }

  function handleRestoreDraft(name: string) {
    const draft = draftStore.restore(name);
    if (!draft) return;
    const parsedCategory = TaskCategorySchema.safeParse(draft.category);
    setTitle(draft.title);
    setPrompt(draft.prompt);
    setCategory(parsedCategory.success ? parsedCategory.data : "execution-request");
    setDraftName(draft.name);
    setDraftError(null);
    // Restoring a draft only populates the form; it never submits it.
  }

  async function handleRemoveDraft(name: string) {
    setDraftError(null);
    try {
      if (draftStore.remove(name)) {
        setDrafts(draftStore.list());
        if (draftName === name) setDraftName("");
      }
    } catch (err) {
      setDraftError(err instanceof DraftError ? err.message : "Failed to remove draft");
    }
  }

  async function handleExportDrafts() {
    setDraftError(null);
    try {
      const json = draftStore.export();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `agentmesh-drafts-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : "Failed to export drafts");
    }
  }

  async function handleImportFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setDraftError(null);
    try {
      const text = await file.text();
      const result = draftStore.import(text);
      if (!result.ok) {
        setDraftError(result.message);
        return;
      }
      setDrafts(draftStore.list());
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : "Failed to import drafts");
    } finally {
      e.target.value = "";
    }
  }

  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-12">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="mb-10"
      >
        <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
        <p className="mt-1 text-sm text-foreground-muted">
          Submit a task and watch agents discover, coordinate, and execute it.
        </p>
      </motion.div>

      <div className="grid gap-8 lg:grid-cols-[1fr_380px]">
        {/* Task form */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.06 }}
        >
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-stellar" />
                New task
              </CardTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRandomExample}
                disabled={submitting}
              >
                <Shuffle aria-hidden="true" className="h-3.5 w-3.5" />
                Random example
              </Button>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-6">
                <div className="space-y-2">
                  <Label htmlFor="title">Title</Label>
                  <Input
                    id="title"
                    placeholder="XLM payment — execute if agent risk policy approves"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    required
                    minLength={4}
                    maxLength={120}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Category</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {CATEGORIES.map(({ value, label, description, Icon }) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={category === value}
                        onClick={() => setCategory(value)}
                        className={cn(
                          "flex items-start gap-3 rounded-lg border p-3 text-left transition",
                          category === value
                            ? "border-stellar/60 bg-stellar-soft"
                            : "border-border bg-card-elevated hover:border-border-strong"
                        )}
                      >
                        <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", category === value ? "text-stellar" : "text-foreground-muted")} />
                        <div>
                          <div className={cn("text-xs font-medium", category === value ? "text-stellar" : "text-foreground")}>
                            {label}
                          </div>
                          <div className="mt-0.5 text-[11px] text-foreground-dim">{description}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="prompt">Task prompt</Label>
                  <Textarea
                    id="prompt"
                    placeholder="Describe the task in detail. Include any specific parameters, thresholds, or constraints for the agents."
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    required
                    minLength={8}
                    maxLength={2000}
                    className="min-h-35"
                  />
                  <div className="text-right text-[11px] text-foreground-dim">{prompt.length} / 2000</div>
                </div>

                {error && (
                  <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                    {error}
                  </div>
                )}

                <Button
                  type="submit"
                  size="lg"
                  variant="primary"
                  className="w-full"
                  disabled={submitting}
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Zap className="h-4 w-4" />
                  )}
                  {submitting ? "Dispatching…" : "Dispatch to agents"}
                </Button>
              </form>
            </CardContent>
          </Card>
        </motion.div>

        {/* Sidebar: recent + example */}
        <div className="space-y-5">
          <motion.div
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.45, delay: 0.12 }}
          >
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-gensyn" />
                  Recent tasks
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-foreground-muted">
                  View all submitted tasks and their live coordination timelines.
                </p>
                <Button asChild variant="outline" className="w-full">
                  <Link href="/tasks">
                    View all tasks
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.45, delay: 0.18 }}
          >
            <Card>
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
                <CardTitle className="flex items-center gap-2">
                  <Save className="h-4 w-4 text-stellar" />
                  Saved drafts
                </CardTitle>
                {drafts.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleExportDrafts}
                    disabled={submitting}
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export
                  </Button>
                )}
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-2">
                  <Label htmlFor="draft-name">Draft name</Label>
                  <Input
                    id="draft-name"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="My task draft"
                    maxLength={100}
                  />
                  <Button
                    type="button"
                    onClick={handleSaveDraft}
                    disabled={submitting || !draftName.trim()}
                    className="w-full"
                  >
                    <Save className="h-3.5 w-3.5 mr-2" />
                    {submitting ? "Saving…" : "Save draft"}
                  </Button>
                </div>

                {draftError && (
                  <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                    {draftError}
                  </div>
                )}

                <div className="space-y-1">
                  {drafts.length === 0 ? (
                    <p className="text-[11px] text-foreground-muted">No saved drafts.</p>
                  ) : (
                    drafts.map((draft) => (
                      <div key={draft.name} className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="flex-1 text-left underline-offset-4 hover:underline"
                          onClick={() => handleRestoreDraft(draft.name)}
                        >
                          {draft.name}
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveDraft(draft.name);
                          }}
                          aria-label={`Delete draft ${draft.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-2 pt-2 border-t border-border/50">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => draftFileRef.current?.click()}
                    disabled={submitting}
                  >
                    <Upload className="h-3.5 w-3.5 mr-2" />
                    Import drafts
                  </Button>
                  <input
                    ref={draftFileRef}
                    type="file"
                    accept=".json"
                    hidden
                    onChange={handleImportFileChange}
                  />
                </div>
              </CardContent>
            </Card>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.45, delay: 0.18 }}
          >
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Pipeline overview</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {[
                  { step: "01", label: "Stellar discovery", badge: "stellar" as const, desc: "Agents resolved from account data entries" },
                  { step: "02", label: "AXL coordination", badge: "gensyn" as const, desc: "A2A delegation across 3 real mesh nodes" },
                  { step: "03", label: "Stellar execution", badge: "settlement" as const, desc: "Native XLM payment submitted to testnet" },
                  { step: "04", label: "Atomic audit", badge: "stellar" as const, desc: "SHA-256 digest recorded with manageData" },
                ].map(({ step, label, badge, desc }) => (
                  <div key={step} className="flex items-start gap-3">
                    <span className="font-mono text-[10px] text-foreground-dim mt-0.5 w-5 shrink-0">{step}</span>
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-foreground">{label}</span>
                        <Badge variant={badge} className="text-[9px]">{badge}</Badge>
                      </div>
                      <p className="text-[11px] text-foreground-dim mt-0.5">{desc}</p>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
