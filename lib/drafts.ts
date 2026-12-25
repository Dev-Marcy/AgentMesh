/**
 * Versioned, validated task draft workflow backed by the browser's localStorage.
 *
 * Drafts are named snapshots of a task-in-progress (title, prompt, category)
 * that the user explicitly saves, restores, and removes. Restoring a draft
 * only populates the form -- it never submits anything.
 *
 * Storage layout (key `agentmesh:drafts`):
 *   { version: 1, drafts: { [name]: Draft } }
 *
 * Pre-versioned (v0) envelopes found in storage are migrated on every read:
 * each entry is validated and promoted to the current version, generating an
 * id and timestamps where missing. Entries that cannot be migrated are
 * dropped and reported so recovery never crashes on legacy or corrupt data.
 *
 * Size bounds keep the workflow robust against quota pressure:
 *   - at most MAX_DRAFT_COUNT named drafts
 *   - at most MAX_DRAFT_BYTES per draft
 *   - at most MAX_TOTAL_BYTES across all drafts
 */

import { TaskCategorySchema } from "./types";
import { z } from "zod";

export const DRAFT_VERSION = 1;
export const DRAFT_STORAGE_KEY = "agentmesh:drafts";

export const MAX_DRAFT_COUNT = 50;
export const MAX_DRAFT_BYTES = 64 * 1024;
export const MAX_TOTAL_BYTES = 512 * 1024;

const DraftSchema = z.object({
  version: z.literal(DRAFT_VERSION),
  id: z.string().min(1),
  name: z.string().min(1).max(100),
  title: z.string().min(1).max(120),
  prompt: z.string().min(1).max(2000),
  category: TaskCategorySchema,
  updatedAt: z.string().min(1),
  createdAt: z.string().min(1),
});

export type Draft = z.infer<typeof DraftSchema>;

export interface DraftInput {
  name: string;
  title: string;
  prompt: string;
  category: string;
}

export interface DraftSummary {
  name: string;
  updatedAt: string;
  size: number;
}

export type ImportResult =
  | { ok: true; imported: Draft[] }
  | {
      ok: false;
      code: "import-failed";
      message: string;
      details?: string[];
    };

export type DraftErrorCode =
  | "storage-disabled"
  | "quota-exceeded"
  | "conflict"
  | "not-found"
  | "invalid"
  | "import-failed";

export class DraftError extends Error {
  readonly code: DraftErrorCode;

  constructor(code: DraftErrorCode, message: string) {
    super(message);
    this.name = "DraftError";
    this.code = code;
  }
}

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function now(): string {
  return new Date().toISOString();
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function totalBytes(drafts: Iterable<[string, Draft]>): number {
  let size = 0;
  for (const [, draft] of drafts) size += byteLength(draft);
  return size;
}

const EnvelopeSchema = z.object({
  version: z.number().int().nonnegative().optional(),
  drafts: z.record(z.string(), z.unknown()),
});

function migrateEntry(key: string, value: unknown, stamp: string): Draft | null {
  const raw = z
    .object({
      name: z.string().optional(),
      title: z.string().optional(),
      prompt: z.string().optional(),
      category: z.string().optional(),
    })
    .safeParse(value);
  if (!raw.success) return null;

  const { name: rawName, title, prompt, category } = raw.data;
  const name = (rawName ?? key).trim();
  if (!name || !title || !prompt) return null;

  const parsedCategory = TaskCategorySchema.safeParse(category);
  if (!parsedCategory.success) return null;

  const draft: Draft = {
    version: DRAFT_VERSION,
    id: crypto.randomUUID(),
    name,
    title: String(title).trim(),
    prompt: String(prompt).trim(),
    category: parsedCategory.data,
    updatedAt: stamp,
    createdAt: stamp,
  };

  return DraftSchema.safeParse(draft).success ? draft : null;
}

function readEnvelope(serialized: string | null): {
  drafts: Map<string, Draft>;
  dropped: string[];
} {
  const dropped: string[] = [];
  const drafts = new Map<string, Draft>();

  if (!serialized) return { drafts, dropped };

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    // Corrupt storage is recovered as an empty draft box rather than
    // crashing the workflow.
    dropped.push(DRAFT_STORAGE_KEY);
    return { drafts, dropped };
  }

  const envelope = EnvelopeSchema.safeParse(parsed);
  if (!envelope.success) {
    dropped.push(DRAFT_STORAGE_KEY);
    return { drafts, dropped };
  }

  const { version, drafts: records } = envelope.data;
  const stamp = now();

  if (version !== undefined && version > DRAFT_VERSION) {
    // A future format we cannot interpret: keep nothing, report everything.
    for (const key of Object.keys(records)) dropped.push(key);
    return { drafts, dropped };
  }

  for (const [key, value] of Object.entries(records)) {
    const candidate = value as Record<string, unknown> | undefined;
    // Current-version entries are validated and kept as-is; anything older
    // (including pre-versioned v0 data) is migrated entry by entry.
    if (candidate && candidate.version === DRAFT_VERSION) {
      const parsed = DraftSchema.safeParse(candidate);
      if (parsed.success) drafts.set(parsed.data.name, parsed.data);
      else dropped.push(key);
      continue;
    }
    const migrated = migrateEntry(key, value, stamp);
    if (migrated) drafts.set(migrated.name, migrated);
    else dropped.push(key);
  }

  return { drafts, dropped };
}

function importFailed(message: string, details?: string[]): ImportResult {
  return { ok: false, code: "import-failed", message, details };
}

export class DraftStore {
  private readonly storage: DraftStorage | null;
  private readonly key: string;

  constructor(storage: DraftStorage | null, options: { key?: string } = {}) {
    this.storage = storage;
    this.key = options.key ?? DRAFT_STORAGE_KEY;
  }

  /** All readable drafts, newest first. Returns an empty list when storage is disabled. */
  list(): DraftSummary[] {
    if (!this.storage) return [];
    const { drafts } = this.read();
    return [...drafts.entries()]
      .map(([name, draft]) => ({ name, updatedAt: draft.updatedAt, size: byteLength(draft) }))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  }

  /** A deep copy of the named draft, or `null` when it does not exist. Never submits. */
  restore(name: string): Draft | null {
    if (!this.storage) return null;
    const { drafts } = this.read();
    const draft = drafts.get(name);
    return draft ? (JSON.parse(JSON.stringify(draft)) as Draft) : null;
  }

  /**
   * Validate and persist a named draft.
   *
   * Throws `DraftError` with code `conflict` when a draft with the same name
   * already exists -- the stored draft and the caller's unsaved edits are both
   * left untouched. Throws `quota-exceeded` when per-draft or total size
   * bounds would be violated, without modifying storage.
   */
  save(input: DraftInput): Draft {
    if (!this.storage) {
      throw new DraftError("storage-disabled", "localStorage is unavailable or disabled in this browser");
    }

    const name = input.name.trim();
    if (!name) throw new DraftError("invalid", "Draft name is required");
    if (name.length > 100) throw new DraftError("invalid", "Draft name must be at most 100 characters");

    const title = input.title.trim();
    if (!title) throw new DraftError("invalid", "Title is required");
    if (title.length > 120) throw new DraftError("invalid", "Title must be at most 120 characters");

    const prompt = input.prompt.trim();
    if (!prompt) throw new DraftError("invalid", "Prompt is required");
    if (prompt.length > 2000) throw new DraftError("invalid", "Prompt must be at most 2000 characters");

    const category = TaskCategorySchema.safeParse(input.category);
    if (!category.success) throw new DraftError("invalid", "Invalid task category");

    const { drafts } = this.read();
    if (drafts.has(name)) {
      throw new DraftError("conflict", `A draft named "${name}" already exists`);
    }

    const stamp = now();
    const draft: Draft = {
      version: DRAFT_VERSION,
      id: crypto.randomUUID(),
      name,
      title,
      prompt,
      category: category.data,
      updatedAt: stamp,
      createdAt: stamp,
    };

    if (byteLength(draft) > MAX_DRAFT_BYTES) {
      throw new DraftError("quota-exceeded", `Draft "${name}" exceeds the ${MAX_DRAFT_BYTES / 1024} KiB size limit`);
    }

    const updated = new Map(drafts).set(name, draft);
    if (updated.size > MAX_DRAFT_COUNT) {
      throw new DraftError("quota-exceeded", `Draft box is limited to ${MAX_DRAFT_COUNT} drafts`);
    }
    if (totalBytes(updated) > MAX_TOTAL_BYTES) {
      throw new DraftError("quota-exceeded", "Draft box quota would be exceeded");
    }

    this.persist(updated);
    return draft;
  }

  /** Remove the named draft. Returns `false` when nothing was removed. */
  remove(name: string): boolean {
    if (!this.storage) {
      throw new DraftError("storage-disabled", "localStorage is unavailable or disabled in this browser");
    }
    const { drafts } = this.read();
    if (!drafts.has(name)) return false;
    const updated = new Map(drafts);
    updated.delete(name);
    this.persist(updated);
    return true;
  }

  /** Serialize every draft as a versioned JSON envelope. */
  export(): string {
    if (!this.storage) {
      return JSON.stringify({ version: DRAFT_VERSION, drafts: {} });
    }
    const { drafts } = this.read();
    return JSON.stringify({ version: DRAFT_VERSION, drafts: Object.fromEntries(drafts) });
  }

  /**
   * Strictly import a JSON envelope.
   *
   * Malformed JSON, an unknown schema version, any invalid or oversized
   * draft, any name that already exists, or a total quota violation rejects
   * the entire import and leaves storage untouched. v0 entries are migrated
   * to the current version as part of the import.
   */
  import(serialized: string): ImportResult {
    if (!this.storage) {
      return importFailed("localStorage is unavailable or disabled in this browser");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch {
      return importFailed("Malformed JSON: the import file could not be parsed");
    }

    const envelope = EnvelopeSchema.safeParse(parsed);
    if (!envelope.success) {
      return importFailed("Import envelope is malformed: expected { version, drafts }");
    }

    if (envelope.data.version !== undefined && envelope.data.version > DRAFT_VERSION) {
      return importFailed(`Unsupported draft version ${envelope.data.version}`);
    }

    const { drafts } = this.read();
    const stamp = now();
    const imported: Draft[] = [];

    for (const [key, value] of Object.entries(envelope.data.drafts)) {
      const migrated = migrateEntry(key, value, stamp);
      if (!migrated) {
        return importFailed(`Invalid draft entry "${key}"`);
      }
      if (drafts.has(migrated.name)) {
        return importFailed(`Draft "${migrated.name}" already exists; import aborted to preserve existing drafts`);
      }
      if (byteLength(migrated) > MAX_DRAFT_BYTES) {
        return importFailed(`Draft "${migrated.name}" exceeds the ${MAX_DRAFT_BYTES / 1024} KiB size limit`, [
          migrated.name,
        ]);
      }
      imported.push(migrated);
    }

    const merged = new Map(drafts);
    for (const draft of imported) merged.set(draft.name, draft);
    if (merged.size > MAX_DRAFT_COUNT) {
      return importFailed(`Import would exceed the ${MAX_DRAFT_COUNT} draft limit`);
    }
    if (totalBytes(merged) > MAX_TOTAL_BYTES) {
      return importFailed("Import would exceed the draft box quota");
    }

    this.persist(merged);
    return { ok: true, imported };
  }

  private read(): { drafts: Map<string, Draft>; dropped: string[] } {
    if (!this.storage) return { drafts: new Map(), dropped: [] };
    let serialized: string | null;
    try {
      serialized = this.storage.getItem(this.key);
    } catch {
      return { drafts: new Map(), dropped: [this.key] };
    }
    return readEnvelope(serialized);
  }

  private persist(drafts: Map<string, Draft>): void {
    if (!this.storage) return;
    const serialized = JSON.stringify({ version: DRAFT_VERSION, drafts: Object.fromEntries(drafts) });
    try {
      this.storage.setItem(this.key, serialized);
    } catch (error) {
      if (isQuotaError(error)) {
        throw new DraftError("quota-exceeded", "Draft storage quota exceeded");
      }
      throw new DraftError("storage-disabled", "Unable to write to localStorage");
    }
  }
}

function isQuotaError(error: unknown): boolean {
  if (error instanceof DOMException) return error.name === "QuotaExceededError";
  if (error && typeof error === "object" && "code" in error) {
    return (error as Record<string, unknown>).code === 22;
  }
  if (error instanceof Error) {
    return /quota|exceeded/i.test(error.message);
  }
  return false;
}

function createBrowserStorage(): DraftStorage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    // Probe access: some browser configurations (private mode, disabled
    // storage) throw even on a read.
    localStorage.getItem(DRAFT_STORAGE_KEY);
    return localStorage;
  } catch {
    return null;
  }
}

export function createBrowserStore(): DraftStore {
  return new DraftStore(createBrowserStorage());
}

/**
 * Draft store wired to the browser's localStorage. Degrades gracefully
 * (every operation reports `storage-disabled`) when storage is unavailable.
 */
export const draftStore = createBrowserStore();
