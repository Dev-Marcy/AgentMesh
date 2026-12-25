/**
 * Read-only deployment smoke probes (#71).
 *
 * A working homepage alone cannot establish that the deployed proxies and
 * streaming transport are connected, so each boundary is probed and
 * reported separately:
 *
 *   web:<route>     public Next.js pages (HTML + AgentMesh marker)
 *   api:tasks       proxied Express task list (JSON schema)
 *   api:topology    topology snapshot (JSON schema)
 *   backend:health  optional direct Express health (Testnet identity)
 *   stream:<taskId> optional existing-task SSE stream (first frame)
 *
 * Every probe is a plain GET with a bounded timeout. Probes never create
 * tasks, trigger payments, or call model/Stellar providers: `/api/agents`
 * is deliberately not probed because it performs Horizon discovery.
 */
import { z } from "zod";
import {
  CoordinationEventSchema,
  TaskSchema,
  TopologySnapshotSchema,
} from "@/lib/types";

export interface SmokeOptions {
  /** Public web origin, e.g. https://agentmesh.example.com */
  baseUrl: string;
  /** Optional direct Express origin for the backend health boundary. */
  backendUrl?: string;
  /** Optional existing task id whose event stream should be probed. */
  taskId?: string;
  /** Per-probe timeout in milliseconds (default 5000). */
  timeoutMs?: number;
}

export interface SmokeResult {
  boundary: string;
  url: string;
  ok: boolean;
  detail: string;
  durationMs: number;
}

export interface SmokeReport {
  ok: boolean;
  results: SmokeResult[];
}

export const DEFAULT_TIMEOUT_MS = 5_000;
const WEB_ROUTES = ["/", "/dashboard", "/tasks", "/agents"] as const;
const MAX_BODY_BYTES = 1_000_000;

const TasksResponseSchema = z.object({ tasks: z.array(TaskSchema) });
const TopologyResponseSchema = z.object({ topology: TopologySnapshotSchema });
const HealthResponseSchema = z.object({
  ok: z.literal(true),
  network: z.literal("stellar-testnet"),
});
const ErrorResponseSchema = z.object({ error: z.string() });

type FetchFn = typeof fetch;

function normalizeOrigin(raw: string, flag: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${flag} is not a valid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${flag} must be http(s), got ${url.protocol}`);
  }
  return url.origin + url.pathname.replace(/\/$/, "");
}

function contentTypeOf(res: Response): string {
  return (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

/** Classify a non-2xx API response, naming a suspended backend distinctly. */
function describeHttpFailure(
  res: Response,
  bodyText: string,
  boundaryLabel: string
): string {
  const routing = res.headers.get("x-render-routing");
  let errorMessage: string | undefined;
  try {
    const parsed = ErrorResponseSchema.safeParse(JSON.parse(bodyText));
    if (parsed.success) errorMessage = parsed.data.error;
  } catch {
    /* non-JSON error body: status alone describes it */
  }
  if (
    routing === "suspend" ||
    (res.status === 503 && /suspend/i.test(errorMessage ?? ""))
  ) {
    return `${boundaryLabel} backend is suspended (HTTP ${res.status}); wake or redeploy the backend service, the web tier is reachable`;
  }
  if (routing === "no-server") {
    return `${boundaryLabel} misrouted: no service at the configured backend URL (HTTP ${res.status})`;
  }
  return `${boundaryLabel} returned HTTP ${res.status}${errorMessage ? `: ${errorMessage}` : ""}`;
}

async function readBoundedText(res: Response): Promise<string> {
  const text = await res.text();
  return text.length > MAX_BODY_BYTES ? text.slice(0, MAX_BODY_BYTES) : text;
}

interface ProbeContext {
  fetchFn: FetchFn;
  timeoutMs: number;
}

async function probe(
  ctx: ProbeContext,
  boundary: string,
  url: string,
  check: (res: Response) => Promise<string>,
  timeoutDetail?: string
): Promise<SmokeResult> {
  const started = Date.now();
  const done = (ok: boolean, detail: string): SmokeResult => ({
    boundary,
    url,
    ok,
    detail,
    durationMs: Date.now() - started,
  });
  let res: Response;
  try {
    res = await ctx.fetchFn(url, {
      method: "GET",
      headers: { Accept: "text/html, application/json, text/event-stream" },
      redirect: "follow",
      signal: AbortSignal.timeout(ctx.timeoutMs),
    });
  } catch (error) {
    if (isTimeout(error)) {
      return done(
        false,
        timeoutDetail ??
          `timed out after ${ctx.timeoutMs}ms (hanging boundary)`
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    return done(false, `unreachable: ${message}`);
  }
  /* A redirect that lands on another origin means the route is misrouted
     to a different deployment, however healthy that deployment looks. */
  try {
    if (new URL(res.url).origin !== new URL(url).origin) {
      await res.body?.cancel().catch(() => undefined);
      return done(false, `misrouted: redirected to ${new URL(res.url).origin}`);
    }
  } catch {
    /* res.url may be empty for synthetic responses; skip the check */
  }
  try {
    return done(true, await check(res));
  } catch (error) {
    return done(false, error instanceof Error ? error.message : String(error));
  }
}

function expectHtml(res: Response, body: string, route: string): string {
  const type = contentTypeOf(res);
  if (!res.ok) throw new Error(describeHttpFailure(res, body, `web ${route}`));
  if (type !== "text/html") {
    throw new Error(
      `misrouted: web ${route} returned ${type || "no content-type"}, expected text/html`
    );
  }
  if (!body.includes("AgentMesh")) {
    throw new Error(`web ${route} HTML does not contain the AgentMesh marker`);
  }
  return `HTTP ${res.status} text/html with AgentMesh marker`;
}

function expectJson<T>(
  res: Response,
  body: string,
  label: string,
  schema: z.ZodType<T>
): T {
  const type = contentTypeOf(res);
  if (!res.ok) throw new Error(describeHttpFailure(res, body, label));
  if (type !== "application/json" && !type.endsWith("+json")) {
    throw new Error(
      `misrouted: ${label} returned ${type || "no content-type"}, expected application/json (a proxy or SPA fallback is answering instead of the API)`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`malformed: ${label} body is not valid JSON`);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".") || "(root)";
    throw new Error(
      `malformed: ${label} schema mismatch at ${path}: ${issue?.message ?? "invalid"}`
    );
  }
  return result.data;
}

/** Read until the first complete SSE frame, bounded by the probe timeout. */
async function expectStreamFrame(
  res: Response,
  taskId: string,
  timeoutMs: number
): Promise<string> {
  const type = contentTypeOf(res);
  if (!res.ok) {
    throw new Error(describeHttpFailure(res, await readBoundedText(res), "stream"));
  }
  if (type !== "text/event-stream") {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(
      `misrouted: stream returned ${type || "no content-type"}, expected text/event-stream`
    );
  }
  if (!res.body) throw new Error("stream response has no body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (!buffer.includes("\n\n") && !buffer.includes("\r\n\r\n")) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `stream opened but no event frame arrived within ${timeoutMs}ms`
        );
      }
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(
                  `stream opened but no event frame arrived within ${timeoutMs}ms`
                )
              ),
            remaining
          )
        ),
      ]);
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length > MAX_BODY_BYTES) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const frame = buffer.split(/\r?\n\r?\n/)[0] ?? "";
  const dataLines = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim());
  if (dataLines.length === 0) {
    /* A heartbeat/comment-only first frame still proves the transport is
       connected; the stored history replay follows it. */
    if (frame.startsWith(":")) return "HTTP 200 text/event-stream, heartbeat frame";
    throw new Error("malformed: first stream frame carries no data");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(dataLines.join("\n"));
  } catch {
    throw new Error("malformed: stream frame data is not valid JSON");
  }
  const event = CoordinationEventSchema.safeParse(parsed);
  if (!event.success) {
    throw new Error("malformed: stream frame is not a CoordinationEvent");
  }
  if (event.data.taskId !== taskId) {
    throw new Error(
      `misrouted: stream frame is for task ${event.data.taskId}, expected ${taskId}`
    );
  }
  return `HTTP 200 text/event-stream, first frame ${event.data.type} (${event.data.id})`;
}

export async function runDeploymentSmoke(
  options: SmokeOptions,
  fetchFn: FetchFn = fetch
): Promise<SmokeReport> {
  const base = normalizeOrigin(options.baseUrl, "--base-url");
  const backend = options.backendUrl
    ? normalizeOrigin(options.backendUrl, "--backend-url")
    : undefined;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("--timeout-ms must be a positive number");
  }
  const ctx: ProbeContext = { fetchFn, timeoutMs };
  const probes: Promise<SmokeResult>[] = [];

  for (const route of WEB_ROUTES) {
    probes.push(
      probe(ctx, `web:${route}`, `${base}${route}`, async (res) =>
        expectHtml(res, await readBoundedText(res), route)
      )
    );
  }
  probes.push(
    probe(ctx, "api:tasks", `${base}/api/tasks`, async (res) => {
      const data = expectJson(
        res,
        await readBoundedText(res),
        "api:tasks",
        TasksResponseSchema
      );
      return `HTTP ${res.status} application/json, ${data.tasks.length} task(s) via proxy`;
    })
  );
  probes.push(
    probe(ctx, "api:topology", `${base}/api/topology`, async (res) => {
      const data = expectJson(
        res,
        await readBoundedText(res),
        "api:topology",
        TopologyResponseSchema
      );
      return `HTTP ${res.status} application/json, ${data.topology.peers.length} peer(s)`;
    })
  );
  if (backend) {
    probes.push(
      probe(ctx, "backend:health", `${backend}/health`, async (res) => {
        expectJson(res, await readBoundedText(res), "backend:health", HealthResponseSchema);
        return `HTTP ${res.status} application/json, ok on stellar-testnet`;
      })
    );
  }
  if (options.taskId) {
    const taskId = options.taskId;
    probes.push(
      probe(
        ctx,
        `stream:${taskId}`,
        `${base}/api/stream/${encodeURIComponent(taskId)}`,
        (res) => expectStreamFrame(res, taskId, timeoutMs),
        /* The Next proxy holds response headers until the first frame, so
           an unknown task id (no stored events, heartbeat at 15s) surfaces
           as a fetch timeout rather than an empty stream. */
        `no stream frame within ${timeoutMs}ms (unknown task id, or event transport not flushing)`
      )
    );
  }

  const results = await Promise.all(probes);
  return { ok: results.every((r) => r.ok), results };
}

/** 0 = every boundary healthy, 1 = at least one boundary failed. */
export function smokeExitCode(report: SmokeReport): number {
  return report.ok ? 0 : 1;
}

export function formatSmokeReport(report: SmokeReport): string {
  const lines = report.results.map(
    (r) =>
      `${r.ok ? "PASS" : "FAIL"} ${r.boundary} ${r.url} (${r.durationMs}ms) — ${r.detail}`
  );
  const failed = report.results.filter((r) => !r.ok);
  lines.push(
    report.ok
      ? `deployment smoke: all ${report.results.length} boundaries healthy`
      : `deployment smoke: ${failed.length}/${report.results.length} boundaries failed: ${failed
          .map((r) => r.boundary)
          .join(", ")}`
  );
  return lines.join("\n");
}

export interface SmokeCliArgs extends SmokeOptions {
  json: boolean;
  help: boolean;
}

export const SMOKE_USAGE = `Usage: pnpm smoke:deployment --base-url <url> [options]

Read-only deployment smoke check for the web, proxied API and event
stream boundaries. Probes are plain GETs: no task creation, payments or
provider calls.

Options:
  --base-url <url>     Public web origin (or SMOKE_BASE_URL / NEXT_PUBLIC_APP_URL)
  --backend-url <url>  Optional direct Express origin; probes /health
  --task-id <id>       Optional existing task id; probes its SSE stream
  --timeout-ms <n>     Per-probe timeout (default ${DEFAULT_TIMEOUT_MS})
  --json               Print the report as JSON
  --help               Show this help

Exit codes: 0 all boundaries healthy, 1 a boundary failed, 2 usage error.`;

export function parseSmokeArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): SmokeCliArgs {
  const args: SmokeCliArgs = {
    baseUrl: env.SMOKE_BASE_URL ?? env.NEXT_PUBLIC_APP_URL ?? "",
    backendUrl: env.SMOKE_BACKEND_URL,
    taskId: env.SMOKE_TASK_ID,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${flag} requires a value`);
      return next;
    };
    switch (flag) {
      case "--base-url":
        args.baseUrl = value();
        break;
      case "--backend-url":
        args.backendUrl = value();
        break;
      case "--task-id":
        args.taskId = value();
        break;
      case "--timeout-ms": {
        const parsed = Number(value());
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new Error("--timeout-ms must be a positive number");
        }
        args.timeoutMs = parsed;
        break;
      }
      case "--json":
        args.json = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        throw new Error(`unknown argument: ${flag}`);
    }
  }
  if (!args.help && !args.baseUrl) {
    throw new Error("--base-url is required (or set SMOKE_BASE_URL)");
  }
  return args;
}
