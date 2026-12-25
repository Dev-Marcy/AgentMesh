/**
 * Opt-in local AXL transport simulator.
 *
 * Implements the subset of the AXL node API used by `lib/axl/client.ts`:
 *
 *   GET  /topology          deterministic fixture topology
 *   POST /send              stores a raw message in the destination inbox
 *   GET  /recv              drains this node's inbox (204 when empty)
 *   POST /a2a/{peer_id}     returns a scripted JSON-RPC reply
 *
 * The simulator is isolated from Stellar and model providers: it only depends
 * on Node's HTTP server and deterministic fixtures. Use it to develop and test
 * multi-agent delegation without the optional AXL stack.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export type SimulatorPeer = {
  peerId: string;
  address?: string;
  lastSeen?: string;
};

export type SimulatorReply = {
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
  delayMs?: number;
  disconnect?: boolean;
  status?: number;
};

export type SimulatorOptions = {
  port?: number;
  host?: string;
  ourIpv6?: string;
  selfPeerId?: string;
  peers?: SimulatorPeer[];
  inboxes?: Record<string, string[]>;
  replies?: Record<string, SimulatorReply | SimulatorReply[]>;
  defaultReply?: SimulatorReply;
};

export type SimulatorHandle = {
  host: string;
  port: number;
  url: string;
  selfPeerId: string;
  peers: SimulatorPeer[];
};

export const FIXTURE_PEER_IDS = {
  orchestrator: "1".repeat(64),
  research: "2".repeat(64),
  risk: "3".repeat(64),
  execution: "4".repeat(64),
} as const;

export const FIXTURE_LAST_SEEN = "2026-01-01T00:00:00.000Z";

/**
 * A complete, deterministic fixture set for local development. Every peer,
 * inbox entry and reply is stable across runs.
 */
export function deterministicSimulatorOptions(
  overrides: SimulatorOptions = {}
): SimulatorOptions {
  return {
    selfPeerId: FIXTURE_PEER_IDS.orchestrator,
    peers: [
      {
        peerId: FIXTURE_PEER_IDS.research,
        address: "tls://fixture-research:9001",
        lastSeen: FIXTURE_LAST_SEEN,
      },
      {
        peerId: FIXTURE_PEER_IDS.risk,
        address: "tls://fixture-risk:9001",
        lastSeen: FIXTURE_LAST_SEEN,
      },
      {
        peerId: FIXTURE_PEER_IDS.execution,
        address: "tls://fixture-execution:9001",
        lastSeen: FIXTURE_LAST_SEEN,
      },
    ],
    inboxes: {
      [FIXTURE_PEER_IDS.orchestrator]: ["fixture: hello from research-alpha"],
    },
    replies: {
      analyze_token: {
        result: {
          sentiment: "neutral",
          volatility24h: 0.12,
          findings: ["fixture research"],
        },
      },
      score_risk: {
        result: {
          risk_score: 2,
          decision: "approved",
          rationale: "fixture approval",
        },
      },
      execute_intent: {
        result: { status: "accepted", network: "stellar-testnet" },
      },
    },
    defaultReply: {
      error: { code: -32601, message: "No scripted simulator reply" },
    },
    ...overrides,
  };
}

type SentMessage = {
  toPeerId: string;
  body: string;
};

export class AXLTransportSimulator {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly ourIpv6: string;
  private readonly selfPeerId: string;
  private readonly peers: SimulatorPeer[];
  private readonly peerIds: Set<string>;
  private readonly inboxes: Map<string, string[]>;
  private readonly replies: Map<string, SimulatorReply[]>;
  private readonly defaultReply: SimulatorReply;
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;
  private started = false;

  readonly sentMessages: SentMessage[] = [];

  constructor(options: SimulatorOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 0;
    this.ourIpv6 = options.ourIpv6 ?? "::1";
    this.selfPeerId = options.selfPeerId ?? FIXTURE_PEER_IDS.orchestrator;
    this.peers = [...(options.peers ?? [])];
    this.defaultReply = options.defaultReply ?? {
      error: { code: -32601, message: "No scripted simulator reply" },
    };

    this.peerIds = new Set([this.selfPeerId]);
    for (const peer of this.peers) {
      if (!peer.peerId) throw new Error("Simulator peers require a peerId");
      if (this.peerIds.has(peer.peerId)) {
        throw new Error(`Duplicate simulator peer ${peer.peerId}`);
      }
      this.peerIds.add(peer.peerId);
    }

    this.inboxes = new Map(
      Object.entries(options.inboxes ?? {}).map(([peerId, messages]) => [
        peerId,
        [...messages],
      ])
    );

    this.replies = new Map(
      Object.entries(options.replies ?? {}).map(([skill, reply]) => [
        skill,
        Array.isArray(reply) ? [...reply] : [reply],
      ])
    );

    this.server = createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        this.writeJson(res, 500, {
          error: error instanceof Error ? error.message : "simulator_error",
        });
      });
    });

    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
  }

  async start(): Promise<SimulatorHandle> {
    if (this.started) throw new Error("Simulator is already running");

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off("error", onError);
        reject(error);
      };
      this.server.once("error", onError);
      this.server.listen(this.requestedPort, this.host, () => {
        this.server.off("error", onError);
        resolve();
      });
    });

    this.started = true;
    const address = this.server.address() as AddressInfo;
    return {
      host: this.host,
      port: address.port,
      url: `http://${this.host}:${address.port}`,
      selfPeerId: this.selfPeerId,
      peers: [...this.peers],
    };
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;

    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      for (const socket of this.sockets) socket.destroy();
      this.sockets.clear();
    });
  }

  get running(): boolean {
    return this.started;
  }

  /** Queue a raw message for `/recv` on `toPeerId`. */
  deliver(toPeerId: string, body: string): void {
    const inbox = this.inboxes.get(toPeerId) ?? [];
    inbox.push(body);
    this.inboxes.set(toPeerId, inbox);
    this.sentMessages.push({ toPeerId, body });
  }

  /** Drain stored messages for a fixture peer. */
  drainInbox(peerId: string): string[] {
    const messages = this.inboxes.get(peerId) ?? [];
    this.inboxes.set(peerId, []);
    return messages;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? this.host}`);

    if (req.method === "GET" && url.pathname === "/topology") {
      this.writeJson(res, 200, {
        our_ipv6: this.ourIpv6,
        our_public_key: this.selfPeerId,
        peers: this.peers.map((peer) => ({
          addr: peer.address ?? `tls://${peer.peerId.slice(0, 8)}:9001`,
          public_key: peer.peerId,
          last_seen: peer.lastSeen ?? FIXTURE_LAST_SEEN,
        })),
        tree: [],
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/send") {
      await this.handleSend(req, res);
      return;
    }

    if (req.method === "GET" && url.pathname === "/recv") {
      this.handleRecv(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname.startsWith("/a2a/")) {
      await this.handleA2A(req, res, decodeURIComponent(url.pathname.slice(5)));
      return;
    }

    this.writeJson(res, 404, { error: "not_found" });
  }

  private async handleSend(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const destination = headerValue(req.headers["x-destination-peer-id"]);
    if (!destination) {
      this.writeJson(res, 400, { error: "missing_destination_peer_id" });
      return;
    }
    if (!this.peerIds.has(destination)) {
      this.writeJson(res, 404, { error: "unknown_peer", peerId: destination });
      return;
    }

    const body = await readBody(req);
    const text = body.toString("utf8");
    this.deliver(destination, text);

    res.writeHead(200, { "X-Sent-Bytes": String(body.byteLength) });
    res.end();
  }

  private handleRecv(req: IncomingMessage, res: ServerResponse): void {
    const inbox = this.inboxes.get(this.selfPeerId) ?? [];
    const body = inbox.shift();
    if (body === undefined) {
      res.writeHead(204);
      res.end();
      return;
    }

    const fromPeerId = headerValue(req.headers["x-from-peer-id"]) ??
      this.peers[0]?.peerId ??
      this.selfPeerId;
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "X-From-Peer-Id": fromPeerId,
    });
    res.end(body);
  }

  private async handleA2A(
    req: IncomingMessage,
    res: ServerResponse,
    peerId: string
  ): Promise<void> {
    if (!this.peerIds.has(peerId)) {
      this.writeJson(res, 404, { error: "unknown_peer", peerId });
      return;
    }

    const raw = await readBody(req);
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    } catch {
      this.writeJson(res, 400, { error: "invalid_json" });
      return;
    }

    const skill = extractSkill(message);
    if (!skill) {
      this.writeJson(res, 400, { error: "missing_skill" });
      return;
    }

    const reply = this.nextReply(skill);
    if (reply.status !== undefined && reply.status !== 200) {
      this.writeJson(res, reply.status, {
        error: reply.error ?? { code: -32603, message: `Simulated ${reply.status}` },
      });
      return;
    }

    if (reply.disconnect) {
      req.socket.destroy();
      return;
    }

    if (reply.delayMs && reply.delayMs > 0) {
      await delay(reply.delayMs);
    }

    this.writeJson(res, 200, {
      jsonrpc: "2.0",
      id: message.id ?? null,
      ...(reply.error ? { error: reply.error } : { result: reply.result ?? null }),
    });
  }

  private nextReply(skill: string): SimulatorReply {
    const queue = this.replies.get(skill);
    if (!queue || queue.length === 0) return this.defaultReply;
    if (queue.length === 1) return queue[0];
    return queue.shift() as SimulatorReply;
  }

  private writeJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }
}

export async function startAXLSimulator(
  options: SimulatorOptions = {}
): Promise<{ simulator: AXLTransportSimulator; handle: SimulatorHandle }> {
  const simulator = new AXLTransportSimulator(options);
  const handle = await simulator.start();
  return { simulator, handle };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function extractSkill(message: Record<string, unknown>): string | undefined {
  const params = message.params as Record<string, unknown> | undefined;
  const inner = params?.message as Record<string, unknown> | undefined;
  const parts = inner?.parts as Array<{ text?: string }> | undefined;
  const text = parts?.[0]?.text;
  if (!text) return undefined;
  try {
    const request = JSON.parse(text) as {
      service?: string;
      request?: { method?: string };
    };
    return request.service ?? request.request?.method;
  } catch {
    return undefined;
  }
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
