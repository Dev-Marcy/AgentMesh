/** Keeps task views current through polling, tab notifications, and tab resume. */
import type { CoordinationEvent, ExecutionResult, Task } from "@/lib/types";
import { openTaskSync, type OpenChannel } from "./sync";

const REQUEST_TIMEOUT_MS = 10_000;
const NOTIFICATION_DELAY_MS = 100;

type Visibility = Pick<
  Document,
  "visibilityState" | "addEventListener" | "removeEventListener"
>;

export type WatchOptions = {
  intervalMs: number;
  page?: Visibility;
  fetch?: typeof fetch;
  openChannel?: OpenChannel;
};

export type TaskDetail = {
  task: Task;
  events: CoordinationEvent[];
  execution: ExecutionResult | null;
};

const revisionOf = (task: Task) => task.revision ?? 0;

/** Insert or replace one row, ignoring a response older than the current row. */
export function mergeTask(tasks: Task[], incoming: Task): Task[] {
  const current = tasks.find((task) => task.id === incoming.id);
  if (current && revisionOf(incoming) < revisionOf(current)) return tasks;
  if (current) return tasks.map((task) => (task.id === incoming.id ? incoming : task));
  return [...tasks, incoming].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** Watch the task list. `onUpdate` gets null while no list has ever loaded. */
export function watchTaskList(
  onUpdate: (tasks: Task[] | null) => void,
  options: WatchOptions
): () => void {
  const page = options.page ?? document;
  let tasks: Task[] | null = null;
  let rowUpdates = 0;

  const poller = startPolling(page, options.intervalMs, async (signal) => {
    const rowUpdatesAtStart = rowUpdates;
    const body = await getJson<{ tasks?: Task[] }>("/api/tasks", signal, options.fetch);
    if (signal.aborted) return;
    // Keep the history on a failed read. Also skip a list requested before a row
    // was refreshed: it can be older than that row, or lack it entirely.
    if (Array.isArray(body?.tasks) && rowUpdates === rowUpdatesAtStart) tasks = body.tasks;
    onUpdate(tasks);
  });

  const changed = new Set<string>();
  const requests = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function refreshRow(taskId: string) {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const body = await getJson<TaskDetail>(taskUrl(taskId), signal, options.fetch);
    if (requests.signal.aborted || !body?.task || !tasks) return;
    rowUpdates += 1;
    tasks = mergeTask(tasks, body.task);
    onUpdate(tasks);
  }

  const sync = openTaskSync(({ taskId, revision }) => {
    // A hidden tab reloads the whole list when it becomes visible.
    if (page.visibilityState === "hidden") return;
    const row = tasks?.find((task) => task.id === taskId);
    if (row && revisionOf(row) >= revision) return;
    changed.add(taskId);
    timer ??= setTimeout(() => {
      timer = undefined;
      for (const id of changed) void refreshRow(id);
      changed.clear();
    }, NOTIFICATION_DELAY_MS);
  }, options.openChannel);

  return () => {
    clearTimeout(timer);
    requests.abort();
    sync.close();
    poller.stop();
  };
}

/** Watch one task. `onUpdate` gets null while the task has never loaded. */
export function watchTask(
  taskId: string,
  onUpdate: (detail: TaskDetail | null) => void,
  options: WatchOptions
): { announce: (revision: number | undefined) => void; stop: () => void } {
  const page = options.page ?? document;
  let detail: TaskDetail | null = null;

  const poller = startPolling(page, options.intervalMs, async (signal) => {
    const body = await getJson<TaskDetail>(taskUrl(taskId), signal, options.fetch);
    if (signal.aborted) return;
    if (body?.task && (!detail || revisionOf(body.task) >= revisionOf(detail.task))) {
      detail = {
        task: body.task,
        events: body.events ?? [],
        execution: body.execution ?? null,
      };
    }
    onUpdate(detail);
  });

  const sync = openTaskSync((change) => {
    if (change.taskId !== taskId || page.visibilityState === "hidden") return;
    if (!detail || revisionOf(detail.task) < change.revision) poller.refresh();
  }, options.openChannel);

  return {
    announce: (revision) => sync.announce(taskId, revision),
    stop() {
      sync.close();
      poller.stop();
    },
  };
}

/**
 * Run `load` now, then on an interval while the page is visible, and at once
 * when it becomes visible again. Runs never overlap; a refresh requested during
 * a run happens right after it.
 */
function startPolling(
  page: Visibility,
  intervalMs: number,
  load: (signal: AbortSignal) => Promise<void>
): { refresh: () => void; stop: () => void } {
  let active: AbortController | null = null;
  let queued = false;
  let stopped = false;

  async function run() {
    const controller = new AbortController();
    active = controller;
    // Without a limit, one hung request would block every later refresh.
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      await load(controller.signal);
    } finally {
      clearTimeout(timeout);
      active = null;
      if (queued && !stopped) {
        queued = false;
        void run();
      }
    }
  }
  function refresh() {
    if (stopped) return;
    if (active) queued = true;
    else void run();
  }
  function onVisibilityChange() {
    if (page.visibilityState !== "hidden") refresh();
  }

  const interval = setInterval(() => {
    if (page.visibilityState !== "hidden" && !active) refresh();
  }, intervalMs);
  page.addEventListener("visibilitychange", onVisibilityChange);
  refresh();

  return {
    refresh,
    stop() {
      stopped = true;
      clearInterval(interval);
      page.removeEventListener("visibilitychange", onVisibilityChange);
      active?.abort();
    },
  };
}

const taskUrl = (taskId: string) => `/api/tasks/${encodeURIComponent(taskId)}`;

/** Null for any failed read, so callers keep what they already show. */
async function getJson<T>(
  url: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<T | null> {
  try {
    const response = await fetchImpl(url, { cache: "no-store", signal });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}
