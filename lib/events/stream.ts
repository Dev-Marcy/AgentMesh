/**
 * Resumable SSE framing for task event streams.
 *
 * Every stored or live event is emitted with a stable `id:` line (the
 * event's own id), so a reconnecting EventSource sends it back as
 * Last-Event-ID and the server resumes strictly after that event instead
 * of replaying the whole task.
 *
 * Recovery rules:
 * - No Last-Event-ID: initial load — replay the full stored history.
 * - Known id: replay only events stored after it.
 * - Unknown/missing-from-history id (e.g. the task store was reset, or
 *   the id belongs to another task): safe recovery is a full replay.
 *   Clients reconcile by event id, so replayed entries never duplicate
 *   timeline rows.
 */
import type { CoordinationEvent } from "@/lib/types";

export type ResumeMode = "initial" | "resumed" | "unknown-id-full-replay";

export function eventsToReplay(
  stored: readonly CoordinationEvent[],
  lastEventId: string | null | undefined
): { events: CoordinationEvent[]; mode: ResumeMode } {
  if (!lastEventId) {
    return { events: [...stored], mode: "initial" };
  }
  const index = stored.findIndex((event) => event.id === lastEventId);
  if (index === -1) {
    return { events: [...stored], mode: "unknown-id-full-replay" };
  }
  return { events: stored.slice(index + 1), mode: "resumed" };
}

/** Frame one event as an SSE message with its stable id. */
export function formatSseEvent(event: CoordinationEvent): string {
  return `id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Merge event lists (initial snapshot + live/replayed stream) into one
 * ordered, duplicate-free timeline. First occurrence of an id wins, so
 * snapshot order is preserved and reconnect replays reconcile in place.
 */
export function mergeEvents(
  existing: readonly CoordinationEvent[],
  incoming: readonly CoordinationEvent[]
): CoordinationEvent[] {
  const seen = new Set<string>();
  const merged: CoordinationEvent[] = [];
  for (const event of [...existing, ...incoming]) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    merged.push(event);
  }
  return merged;
}

type FrameSink = (frame: string) => void;

/**
 * Live SSE subscribers per task. `subscribe` returns the cleanup function
 * the transport must call on disconnect; it removes the listener and
 * drops the task entry once the last subscriber leaves, so heartbeat /
 * listener state never leaks across reconnects.
 */
export class TaskStreamHub {
  private subscribers = new Map<string, Set<FrameSink>>();

  subscribe(taskId: string, send: FrameSink): () => void {
    if (!this.subscribers.has(taskId)) {
      this.subscribers.set(taskId, new Set());
    }
    this.subscribers.get(taskId)!.add(send);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const clients = this.subscribers.get(taskId);
      clients?.delete(send);
      if (clients && clients.size === 0) this.subscribers.delete(taskId);
    };
  }

  publish(event: CoordinationEvent): void {
    const frame = formatSseEvent(event);
    this.subscribers.get(event.taskId)?.forEach((send) => send(frame));
  }

  subscriberCount(taskId: string): number {
    return this.subscribers.get(taskId)?.size ?? 0;
  }
}
