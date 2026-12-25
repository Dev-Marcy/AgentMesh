import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Task } from "@/lib/types";
import { openTaskSync, type OpenChannel, type TaskChange } from "./sync";
import { mergeTask, watchTask, watchTaskList, type TaskDetail } from "./watch";

// Each watcher opens its own real BroadcastChannel, as a separate tab would.
const NEVER = 60_000;
const unsupported: OpenChannel = () => {
  throw new ReferenceError("BroadcastChannel is not defined");
};

function task(id: string, revision: number, fields: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    prompt: "private prompt",
    category: "research",
    status: "coordinating",
    createdAt: `2026-01-01T00:00:0${id.length}.000Z`,
    updatedAt: "2026-01-01T00:00:00.000Z",
    participants: [],
    revision,
    ...fields,
  };
}

function backend(...initial: Task[]) {
  const tasks = new Map(initial.map((entry) => [entry.id, entry]));
  const requests: string[] = [];
  const state = { down: false };
  const fetchStub = (async (input) => {
    const url = String(input);
    requests.push(url);
    if (state.down) return Response.json({ error: "unavailable" }, { status: 503 });
    if (url === "/api/tasks") return Response.json({ tasks: [...tasks.values()] });
    const found = tasks.get(url.replace("/api/tasks/", ""));
    return found
      ? Response.json({ task: found, events: [], execution: null })
      : Response.json({ error: "not_found" }, { status: 404 });
  }) as typeof fetch;
  return {
    fetch: fetchStub,
    requests,
    state,
    set: (entry: Task) => tasks.set(entry.id, entry),
    count: (url: string) => requests.filter((request) => request === url).length,
  };
}

function fakePage() {
  const target = new EventTarget();
  const page = {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    show(visibilityState: DocumentVisibilityState) {
      page.visibilityState = visibilityState;
      target.dispatchEvent(new Event("visibilitychange"));
    },
  };
  return page;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, what: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (condition()) return;
    await sleep(10);
  }
  assert.fail(`Timed out waiting for ${what}`);
}

type Overrides = { intervalMs?: number; openChannel?: OpenChannel; fetch?: typeof fetch };

function openList(t: TestContext, api: ReturnType<typeof backend>, overrides: Overrides = {}) {
  const page = fakePage();
  const view = { tasks: null as Task[] | null, updates: 0 };
  const stop = watchTaskList(
    (tasks) => {
      view.tasks = tasks;
      view.updates += 1;
    },
    { intervalMs: NEVER, page, fetch: api.fetch, ...overrides }
  );
  t.after(stop);
  return { view, page, stop, status: (id: string) => view.tasks?.find((x) => x.id === id)?.status };
}

function openSender(t: TestContext) {
  const sync = openTaskSync();
  t.after(() => sync.close());
  return sync;
}

test("a task created in one tab appears in another without reloading the list", async (t) => {
  const api = backend(task("a", 3));
  const list = openList(t, api);
  await until(() => list.view.tasks !== null, "the first load");

  api.set(task("bb", 1, { status: "submitted" }));
  openSender(t).announce("bb", 1);
  await until(() => list.status("bb") === "submitted", "the new row");
  assert.deepEqual(list.view.tasks?.map(({ id }) => id), ["bb", "a"]);
  assert.deepEqual(api.requests, ["/api/tasks", "/api/tasks/bb"]);
});

test("completion refreshes only the changed row in the list and the open detail", async (t) => {
  const api = backend(task("a", 3), task("bb", 3));
  const list = openList(t, api);
  let detail: TaskDetail | null = null;
  const watcher = watchTask("a", (next) => (detail = next), {
    intervalMs: NEVER,
    page: fakePage(),
    fetch: api.fetch,
  });
  t.after(watcher.stop);
  await until(() => list.view.tasks !== null && detail !== null, "the first load");

  api.set(task("a", 9, { status: "execution-complete" }));
  openSender(t).announce("a", 9);
  await until(
    () => list.status("a") === "execution-complete" && detail?.task.revision === 9,
    "both views to complete"
  );
  assert.equal(api.count("/api/tasks"), 1);
  assert.equal(api.count("/api/tasks/bb"), 0);
});

test("messages carry only ids and revisions, and repeats are dropped", async (t) => {
  const raw = new BroadcastChannel("agentmesh:tasks");
  t.after(() => raw.close());
  const messages: unknown[] = [];
  raw.onmessage = (event) => messages.push((event as MessageEvent).data);
  const received: TaskChange[] = [];
  const receiver = openTaskSync((change) => received.push(change));
  t.after(() => receiver.close());

  const [first, second] = [openSender(t), openSender(t)];
  first.announce("a", 2);
  first.announce("a", 2);
  first.announce("a", 1);
  first.announce("a", undefined);
  await until(() => messages.length > 0, "the first message");
  second.announce("a", 2);
  raw.postMessage({ taskId: "../agents", revision: 1 });
  raw.postMessage({ taskId: "a", revision: "9" });
  raw.postMessage(null);
  first.announce("a", 3);
  await until(() => received.length === 2, "the second revision");
  await sleep(30);
  assert.deepEqual(messages, [
    { taskId: "a", revision: 2 },
    { taskId: "a", revision: 3 },
  ]);
  assert.deepEqual(received, messages);
});

test("a hidden tab goes quiet and catches up when it becomes visible", async (t) => {
  const api = backend(task("a", 3));
  const list = openList(t, api, { intervalMs: 20 });
  await until(() => list.view.tasks !== null, "the first load");
  list.page.show("hidden");
  await sleep(50);
  const before = api.requests.length;

  api.set(task("a", 9, { status: "execution-complete" }));
  openSender(t).announce("a", 9);
  await sleep(200);
  assert.equal(api.requests.length, before);
  assert.equal(list.status("a"), "coordinating");

  list.page.show("visible");
  await until(() => list.status("a") === "execution-complete", "the resumed refresh");
});

test("polling keeps tabs consistent when the channel is unavailable", async (t) => {
  const api = backend(task("a", 3));
  const list = openList(t, api, { intervalMs: 20, openChannel: unsupported });
  await until(() => list.view.tasks !== null, "the first load");
  api.set(task("a", 9, { status: "execution-complete" }));
  api.set(task("bb", 1));
  await until(
    () => list.status("a") === "execution-complete" && list.status("bb") !== undefined,
    "polling"
  );
  openTaskSync(undefined, unsupported).announce("a", 10);
});

test("a failed refresh keeps the history on screen", async (t) => {
  const api = backend(task("a", 3));
  const list = openList(t, api, { intervalMs: 20 });
  await until(() => list.view.tasks !== null, "the first load");
  api.state.down = true;
  const { updates } = list.view;
  await until(() => list.view.updates > updates + 1, "failed polls");
  assert.equal(list.view.tasks?.length, 1);
});

test("a list requested before a row changed cannot roll it back", async (t) => {
  const api = backend(task("a", 3));
  let release = () => {};
  let hold = false;
  const slowList = (async (input, init) => {
    const response = await api.fetch(input, init);
    if (hold && String(input) === "/api/tasks") {
      await new Promise<void>((resolve) => (release = resolve));
    }
    return response;
  }) as typeof fetch;
  const list = openList(t, api, { fetch: slowList });
  await until(() => list.view.tasks !== null, "the first load");

  hold = true;
  list.page.show("visible");
  await until(() => api.count("/api/tasks") === 2, "the slow list request");
  api.set(task("a", 4, { status: "failed" }));
  api.set(task("bb", 1));
  const sender = openSender(t);
  sender.announce("a", 4);
  sender.announce("bb", 1);
  await until(() => list.status("a") === "failed" && list.view.tasks?.length === 2, "the rows");
  const { updates } = list.view;
  release();
  await until(() => list.view.updates > updates, "the slow list response");
  assert.equal(list.status("a"), "failed");
  assert.equal(list.view.tasks?.length, 2);
});

test("mergeTask ignores an older revision", () => {
  const current = [task("a", 5)];
  assert.equal(mergeTask(current, task("a", 4)), current);
  assert.equal(mergeTask(current, task("a", 6))[0].revision, 6);
});

test("stopping a watcher ends polling, notifications, and resume refreshes", async (t) => {
  const api = backend(task("a", 3));
  const list = openList(t, api, { intervalMs: 20 });
  await until(() => list.view.tasks !== null, "the first load");
  list.stop();
  await sleep(20);
  const { updates } = list.view;
  const before = api.requests.length;
  openSender(t).announce("a", 9);
  list.page.show("visible");
  await sleep(200);
  assert.equal(api.requests.length, before);
  assert.equal(list.view.updates, updates);
});
