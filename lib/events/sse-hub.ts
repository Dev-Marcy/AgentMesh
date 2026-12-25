/**
 * Backpressure-aware fan-out for the task event stream.
 *
 * Each client is written to only while its socket accepts data. Once `write()`
 * returns false, frames wait in a bounded per-client queue until `drain`.
 *
 * Overflow policy: a client whose live queue exceeds the limit is disconnected.
 * Frames are never skipped within a connection, so order is preserved; the
 * browser's EventSource reconnects and receives the task history again.
 */
import { sseComment } from "@/lib/events/sse";

export const DEFAULT_QUEUE_LIMIT = 100;
const PING_INTERVAL_MS = 15_000;

type SinkEvent = "drain" | "close" | "error";

/** The subset of `http.ServerResponse` the hub relies on. */
export interface SseSink {
  write(frame: string): boolean;
  destroy(): unknown;
  on(event: SinkEvent, listener: () => void): unknown;
  off(event: SinkEvent, listener: () => void): unknown;
}

export interface SseHubStats {
  activeClients: number;
  activeTasks: number;
  queuedFrames: number;
  droppedFrames: number;
  overflowDisconnects: number;
  errorDisconnects: number;
}

interface Client {
  /** History snapshot taken at connect time; not counted against the limit. */
  replay: readonly string[];
  replayed: number;
  /** Live frames published while the socket is blocked. */
  queue: string[];
  blocked: boolean;
  closed: boolean;
  pump(): void;
  close(cause: "closed" | "overflow" | "error"): void;
}

export class SseHub {
  private channels = new Map<string, Set<Client>>();
  private droppedFrames = 0;
  private overflowDisconnects = 0;
  private errorDisconnects = 0;
  private readonly queueLimit: number;
  private readonly pingIntervalMs: number;

  constructor(options: { queueLimit?: number; pingIntervalMs?: number } = {}) {
    this.queueLimit = options.queueLimit ?? DEFAULT_QUEUE_LIMIT;
    this.pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;
  }

  /** Attach a client to a task stream. Returns an idempotent unsubscribe. */
  subscribe(taskId: string, sink: SseSink, replay: readonly string[] = []): () => void {
    const write = (frame: string) => {
      try {
        client.blocked = !sink.write(frame);
      } catch {
        client.close("error");
      }
    };

    const onDrain = () => {
      client.blocked = false;
      client.pump();
    };
    const onClose = () => client.close("closed");
    // Stays attached after cleanup: an unhandled late 'error' would crash Node.
    const onError = () => client.close("error");

    const ping = setInterval(() => {
      // A blocked client gets no pings; they would only add to its buffer.
      if (!client.blocked && !client.closed) write(sseComment("ping"));
    }, this.pingIntervalMs);
    // The open socket keeps the server alive; this timer never needs to.
    ping.unref();

    const client: Client = {
      replay,
      replayed: 0,
      queue: [],
      blocked: false,
      closed: false,
      pump: () => {
        while (!client.blocked && !client.closed) {
          const frame =
            client.replayed < client.replay.length
              ? client.replay[client.replayed++]
              : client.queue.shift();
          if (frame === undefined) return;
          write(frame);
        }
      },
      close: (cause) => {
        if (client.closed) return;
        client.closed = true;
        clearInterval(ping);
        sink.off("drain", onDrain);
        sink.off("close", onClose);

        if (cause !== "closed") {
          this.droppedFrames +=
            client.queue.length + client.replay.length - client.replayed;
          if (cause === "overflow") this.overflowDisconnects += 1;
          else this.errorDisconnects += 1;
        }
        client.queue = [];
        client.replay = [];
        client.replayed = 0;

        const clients = this.channels.get(taskId);
        clients?.delete(client);
        if (clients?.size === 0) this.channels.delete(taskId);

        if (cause !== "closed") sink.destroy();
      },
    };

    sink.on("drain", onDrain);
    sink.on("close", onClose);
    sink.on("error", onError);

    let clients = this.channels.get(taskId);
    if (!clients) {
      clients = new Set();
      this.channels.set(taskId, clients);
    }
    clients.add(client);
    client.pump();

    return () => client.close("closed");
  }

  publish(taskId: string, frame: string): void {
    this.channels.get(taskId)?.forEach((client) => {
      client.queue.push(frame);
      client.pump();
      if (client.queue.length > this.queueLimit) client.close("overflow");
    });
  }

  stats(): SseHubStats {
    let activeClients = 0;
    let queuedFrames = 0;
    for (const clients of this.channels.values()) {
      activeClients += clients.size;
      for (const client of clients) queuedFrames += client.queue.length;
    }
    return {
      activeClients,
      activeTasks: this.channels.size,
      queuedFrames,
      droppedFrames: this.droppedFrames,
      overflowDisconnects: this.overflowDisconnects,
      errorDisconnects: this.errorDisconnects,
    };
  }
}
