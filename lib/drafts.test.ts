import assert from "node:assert/strict";
import test from "node:test";
import {
  DraftError,
  DraftStore,
  DRAFT_VERSION,
  type Draft,
  type DraftStorage,
  type ImportResult,
} from "./drafts";

function mapStorage(): DraftStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function draftInput(overrides: Partial<DraftInputShape> = {}): DraftInputShape {
  return {
    name: "Test draft",
    title: "Test title",
    prompt: "Test prompt",
    category: "research",
    ...overrides,
  };
}

interface DraftInputShape {
  name: string;
  title: string;
  prompt: string;
  category: string;
}

function assertThrowsCode(fn: () => unknown, code: string): void {
  assert.throws(
    fn,
    (err: unknown) => err instanceof DraftError && (err as DraftError).code === code,
    `expected DraftError with code "${code}"`,
  );
}

test("drafts: save, restore, list, and remove a named draft", () => {
  const store = new DraftStore(mapStorage());

  const draft = store.save(draftInput());
  assert.equal(draft.version, DRAFT_VERSION);
  assert.equal(draft.name, "Test draft");
  assert.equal(draft.title, "Test title");
  assert.equal(draft.prompt, "Test prompt");
  assert.equal(draft.category, "research");
  assert.ok(draft.id);
  assert.ok(draft.createdAt);
  assert.equal(draft.updatedAt, draft.createdAt);

  const restored = store.restore("Test draft");
  assert.ok(restored);
  assert.deepEqual(restored, draft);

  const summaries = store.list();
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].name, "Test draft");
  assert.ok(summaries[0].size > 0);

  assert.equal(store.remove("Test draft"), true);
  assert.equal(store.restore("Test draft"), null);
  assert.equal(store.list().length, 0);
  assert.equal(store.remove("missing"), false);
});

test("drafts: persistence survives a store reload", () => {
  const storage = mapStorage();
  const store1 = new DraftStore(storage);
  const saved = store1.save(draftInput({ name: "Persistent draft" }));

  // Simulate a page reload: brand-new store instance over the same storage.
  const store2 = new DraftStore(storage);
  const restored = store2.restore("Persistent draft");
  assert.ok(restored);
  assert.equal(restored!.id, saved.id);
  assert.equal(restored!.prompt, saved.prompt);
  assert.equal(store2.list().length, 1);
});

test("drafts: conflicting name preserves the stored draft and the edits", () => {
  const store = new DraftStore(mapStorage());

  store.save(draftInput({ name: "Conflict", title: "Original" }));
  const stored = store.restore("Conflict");
  assert.equal(stored!.title, "Original");

  // Saving again under the same name conflicts without touching storage.
  assertThrowsCode(() => store.save(draftInput({ name: "Conflict", title: "Replacement" })), "conflict");
  assert.equal(store.restore("Conflict")!.title, "Original");

  // Saving under a different name succeeds; both drafts coexist.
  const newer = store.save(draftInput({ name: "Conflict copy", title: "Replacement" }));
  assert.equal(newer.name, "Conflict copy");
  assert.equal(store.list().length, 2);
});

test("drafts: invalid input is rejected", () => {
  const store = new DraftStore(mapStorage());

  assertThrowsCode(() => store.save(draftInput({ name: "" })), "invalid");
  assertThrowsCode(() => store.save(draftInput({ title: "" })), "invalid");
  assertThrowsCode(() => store.save(draftInput({ prompt: "" })), "invalid");
  assertThrowsCode(() => store.save(draftInput({ category: "not-a-category" as unknown as string })), "invalid");
  assert.equal(store.list().length, 0);
});

test("drafts: drafts at the validation boundary are accepted", () => {
  const store = new DraftStore(mapStorage());

  const max = store.save(
    draftInput({
      name: "y".repeat(100),
      title: "t".repeat(120),
      prompt: "p".repeat(2000),
    }),
  );
  assert.equal(max.name, "y".repeat(100));
  assert.equal(max.title.length, 120);
  assert.equal(max.prompt.length, 2000);
  assert.equal(store.list().length, 1);

  // One character over any limit is rejected.
  assertThrowsCode(
    () => store.save(draftInput({ title: "t".repeat(121) })),
    "invalid",
  );
  assert.equal(store.list().length, 1);
});

test("drafts: storage disabled degrades gracefully", () => {
  const store = new DraftStore(null);

  assert.equal(store.list().length, 0);
  assert.equal(store.restore("anything"), null);
  assert.equal(store.export(), JSON.stringify({ version: DRAFT_VERSION, drafts: {} }));

  assertThrowsCode(() => store.save(draftInput()), "storage-disabled");
  assertThrowsCode(() => store.remove("x"), "storage-disabled");

  const result: ImportResult = store.import(JSON.stringify({ version: 1, drafts: {} }));
  assert.equal(result.ok, false);
  assert.equal(result.code, "import-failed");
  assert.equal(result.message, "localStorage is unavailable or disabled in this browser");
});

test("drafts: quota errors from the storage surface as quota-exceeded", () => {
  const failingStorage: DraftStorage = {
    getItem: () => null,
    setItem: () => {
      const err = new DOMException("Quota exceeded", "QuotaExceededError");
      throw err;
    },
    removeItem: () => {},
  };
  const store = new DraftStore(failingStorage);

  assertThrowsCode(() => store.save(draftInput()), "quota-exceeded");
  // Nothing was ever persisted, so removing a missing name returns false
  // without touching the failing storage.
  assert.equal(store.remove("x"), false);
});

test("drafts: corrupt storage is recovered as an empty draft box", () => {
  const storage = mapStorage();
  storage.setItem("agentmesh:drafts", "{ not valid json");
  const store = new DraftStore(storage);

  assert.equal(store.list().length, 0);
  assert.equal(store.save(draftInput()).name, "Test draft");
});

test("drafts: v0 (pre-versioned) storage is migrated on read", () => {
  const storage = mapStorage();
  storage.setItem(
    "agentmesh:drafts",
    JSON.stringify({
      drafts: {
        "legacy draft": { name: "legacy draft", title: "Legacy", prompt: "Legacy prompt", category: "risk-analysis" },
        broken: { title: "no name or prompt" },
      },
    }),
  );

  const store = new DraftStore(storage);
  const draft = store.restore("legacy draft");
  assert.ok(draft);
  assert.equal(draft!.version, DRAFT_VERSION);
  assert.equal(draft!.name, "legacy draft");
  assert.equal(draft!.category, "risk-analysis");
  assert.ok(draft!.id);
  assert.ok(draft!.createdAt);
  assert.equal(draft!.updatedAt, draft!.createdAt);
  // The invalid entry was dropped, not fatal.
  assert.equal(store.list().length, 1);
});

test("drafts: export round-trips into a fresh store", () => {
  const storage = mapStorage();
  const store1 = new DraftStore(storage);
  store1.save(draftInput({ name: "Exported" }));

  const json = store1.export();
  const envelope = JSON.parse(json);
  assert.equal(envelope.version, DRAFT_VERSION);
  assert.ok(envelope.drafts["Exported"]);

  const store2 = new DraftStore(mapStorage());
  const result = store2.import(json);
  assert.equal(result.ok, true);
  assert.equal((result as ImportResult & { imported: Draft[] }).imported.length, 1);
  assert.equal(store2.restore("Exported")!.prompt, "Test prompt");
});

test("drafts: import rejects malformed JSON", () => {
  const store = new DraftStore(mapStorage());

  const result = store.import("{ not json");
  assert.equal(result.ok, false);
  assert.equal(store.list().length, 0);
});

test("drafts: import rejects unknown and oversized drafts", () => {
  const store = new DraftStore(mapStorage());

  const badVersion = JSON.stringify({ version: 9, drafts: {} });
  assert.equal(store.import(badVersion).ok, false);

  const oversized = JSON.stringify({
    version: DRAFT_VERSION,
    drafts: { Big: { name: "Big", title: "B", prompt: "x".repeat(70 * 1024), category: "research" } },
  } as unknown as Record<string, unknown>);
  assert.equal(store.import(oversized).ok, false);
  assert.equal(store.list().length, 0);
});

test("drafts: import rejects a draft that conflicts with existing storage", () => {
  const store = new DraftStore(mapStorage());
  store.save(draftInput({ name: "Existing" }));

  const payload = JSON.stringify({
    version: DRAFT_VERSION,
    drafts: {
      Existing: { name: "Existing", title: "Hijack", prompt: "Hijack prompt", category: "research" },
    },
  });
  const result = store.import(payload);
  assert.equal(result.ok, false);
  assert.equal(store.restore("Existing")!.title, "Test title");
  assert.equal(store.list().length, 1);
});

test("drafts: importing then editing does not submit or overwrite until explicitly saved", () => {
  const store = new DraftStore(mapStorage());

  const payload = JSON.stringify({
    version: DRAFT_VERSION,
    drafts: {
      "Imported": { name: "Imported", title: "Before edit", prompt: "Before edit", category: "execution-request" },
    },
  });
  const result = store.import(payload);
  assert.equal(result.ok, true);
  const imported = (result as ImportResult & { imported: Draft[] }).imported[0];

  // Editing the imported draft in memory does not touch storage or submit anything.
  const edited = { ...imported, title: "After edit", prompt: "After edit" };
  assert.equal(store.restore("Imported")!.title, "Before edit");

  // Re-saving under the same imported name conflicts, preserving the stored version.
  assertThrowsCode(() => store.save({ ...edited, name: "Imported" }), "conflict");
  assert.equal(store.restore("Imported")!.title, "Before edit");

  // Saving the edits under a new name works.
  const saved = store.save({ ...edited, name: "Imported (edited)" });
  assert.equal(saved.title, "After edit");
  assert.equal(store.list().length, 2);
});
