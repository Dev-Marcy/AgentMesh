/**
 * Tells other same-origin tabs that a task changed. Messages carry only a task
 * id and revision; receivers fetch the task themselves. Never add task content.
 *
 * Delivery is best effort. Polling stays the source of truth, so a browser
 * without BroadcastChannel only loses the faster refresh.
 */
const CHANNEL = "agentmesh:tasks";

export type TaskChange = { taskId: string; revision: number };

type Channel = Pick<BroadcastChannel, "postMessage" | "close"> & {
  onmessage: ((event: MessageEvent) => void) | null;
};
export type OpenChannel = (name: string) => Channel;

export type TaskSync = {
  announce: (taskId: string, revision: number | undefined) => void;
  close: () => void;
};

const openBroadcastChannel: OpenChannel = (name) => new BroadcastChannel(name);

export function openTaskSync(
  onChange?: (change: TaskChange) => void,
  open: OpenChannel = openBroadcastChannel
): TaskSync {
  // Highest revision sent or received per task, so each is handled once.
  const seen = new Map<string, number>();
  const isNew = ({ taskId, revision }: TaskChange) => {
    if (revision <= (seen.get(taskId) ?? 0)) return false;
    seen.set(taskId, revision);
    return true;
  };

  let channel: Channel | null = null;
  try {
    channel = open(CHANNEL);
    channel.onmessage = ({ data }) => {
      const change = parseChange(data);
      if (change && isNew(change)) onChange?.(change);
    };
  } catch {
    // Unsupported or blocked: polling covers it.
  }

  return {
    announce(taskId, revision) {
      const change = parseChange({ taskId, revision });
      if (!change || !isNew(change)) return;
      try {
        channel?.postMessage(change);
      } catch {
        // Best effort.
      }
    },
    close() {
      if (channel) channel.onmessage = null;
      channel?.close();
      channel = null;
    },
  };
}

function parseChange(data: unknown): TaskChange | null {
  if (typeof data !== "object" || data === null) return null;
  const { taskId, revision } = data as Record<string, unknown>;
  if (typeof taskId !== "string" || !/^[\w-]{1,64}$/.test(taskId)) return null;
  if (!Number.isSafeInteger(revision) || (revision as number) < 1) return null;
  return { taskId, revision: revision as number };
}
