/**
 * Bounded FIFO scheduler for task pipeline runs.
 *
 * Limits how many task pipelines may run at once and how many may wait.
 * When both active and waiting capacity are full, admission fails with a
 * retryable error instead of starting another run.
 */
export class SchedulerFullError extends Error {
  code = "queue_full";
  retryable = true;
  constructor(public readonly taskId?: string) {
    super("Task scheduler is at capacity");
    this.name = "SchedulerFullError";
  }
}

export type SchedulerLimits = {
  maxActive?: number;
  maxWaiting?: number;
  maxConcurrent?: number;
  maxConcurrency?: number;
  concurrencyLimit?: number;
  maxQueue?: number;
  maxQueued?: number;
  queueSize?: number;
  maxPending?: number;
  pendingLimit?: number;
  activeLimit?: number;
  waitingLimit?: number;
  concurrency?: number;
  queueLimit?: number;
  queuedLimit?: number;
  active?: number;
  waiting?: number;
  capacity?: number;
  limit?: number;
  maxActiveTasks?: number;
  maxQueuedTasks?: number;
  maxWaitingTasks?: number;
  maxQueueSize?: number;
  maxQueueLength?: number;
  queueCapacity?: number;
  maxConcurrentTasks?: number;
  concurrencyLimitTasks?: number;
  maxPendingTasks?: number;
  activeConcurrency?: number;
  maxRunning?: number;
  runningLimit?: number;
};

type QueueEntry = {
  taskId: string;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  admittedAt: number;
  started: boolean;
};

export class TaskScheduler {
  private activeLimit: number;
  private waitingLimit: number;
  private activeCount = 0;
  private entries: QueueEntry[] = [];
  private runningIds = new Set<string>();
  private queuedIds = new Set<string>();


  constructor(options?: number | SchedulerLimits, waiting?: number) {
    let opts: SchedulerLimits = {};
    if (typeof options === "number") {
      opts = { maxActive: options, maxWaiting: waiting };
    } else {
      opts = options ?? {};
    }
    this.activeLimit = Math.max(
      1,
      firstDefined([
        opts.maxActive,
        opts.maxActiveTasks,
        opts.maxConcurrent,
        opts.maxConcurrentTasks,
        opts.maxConcurrency,
        opts.concurrencyLimit,
        opts.concurrencyLimitTasks,
        opts.concurrency,
        opts.activeLimit,
        opts.activeConcurrency,
        opts.maxRunning,
        opts.runningLimit,
        opts.capacity,
        opts.limit,
      ]) ?? 2
    );
    this.waitingLimit = Math.max(
      0,
      firstDefined([
        opts.maxWaiting,
        opts.maxWaitingTasks,
        opts.maxQueue,
        opts.maxQueued,
        opts.maxQueuedTasks,
        opts.queueSize,
        opts.maxQueueSize,
        opts.maxQueueLength,
        opts.queueCapacity,
        opts.maxPending,
        opts.maxPendingTasks,
        opts.pendingLimit,
        opts.queueLimit,
        opts.queuedLimit,
        opts.waitingLimit,
        opts.waiting,
        opts.active,
      ]) ?? 2
    );
  }

  get maxActive(): number {
    return this.activeLimit;
  }

  get maxWaiting(): number {
    return this.waitingLimit;
  }

  get active(): number {
    return this.activeCount;
  }

  get waiting(): number {
    return this.entries.length;
  }

  get queued(): string[] {
    return [...this.queuedIds];
  }

  get running(): string[] {
    return [...this.runningIds];
  }

  get queue(): QueueEntry[] {
    return [...this.entries];
  }

  get size(): number {
    return this.activeCount + this.entries.length;
  }

  isFull(): boolean {
    return this.activeCount >= this.activeLimit && this.entries.length >= this.waitingLimit;
  }

  canAccept(): boolean {
    return !this.isFull();
  }

  hasCapacity(): boolean {
    return this.canAccept();
  }

  getState(taskId: string): "queued" | "running" | "idle" {
    if (this.runningIds.has(taskId)) return "running";
    if (this.queuedIds.has(taskId)) return "queued";
    return "idle";
  }

  async schedule(taskId: string, task: () => Promise<unknown>): Promise<unknown> {
    if (this.activeCount < this.activeLimit) {
      return this.start(taskId, task);
    }
    if (this.entries.length >= this.waitingLimit) {
      throw new SchedulerFullError(taskId);
    }
    this.queuedIds.add(taskId);
    return new Promise<unknown>((resolve, reject) => {
      const entry: QueueEntry = {
        taskId,
        run: task,
        resolve,
        reject,
        admittedAt: Date.now(),
        started: false,
      };
      this.entries.push(entry);

    });
  }

  // Aliases
  enqueue = this.schedule.bind(this);
  submit = this.schedule.bind(this);
  run = this.schedule.bind(this);
  execute = this.schedule.bind(this);
  admit = this.schedule.bind(this);
  add = this.schedule.bind(this);
  push = this.schedule.bind(this);

  trySchedule(
    taskId: string,
    task: () => Promise<unknown>
  ):
    | { accepted: true; queued: boolean; position: number; promise: Promise<unknown> }
    | { accepted: false; retryable: true; error: string } {
    if (this.isFull()) {
      return { accepted: false, retryable: true, error: "queue_full" };
    }
    const queued = this.activeCount >= this.activeLimit;
    const promise = this.schedule(taskId, task);
    return {
      accepted: true,
      queued,
      position: queued ? this.entries.length : 0,
      promise,
    };
  }

  tryEnqueue = this.trySchedule.bind(this);
  trySubmit = this.trySchedule.bind(this);
  tryAdmit = this.trySchedule.bind(this);
  tryAdd = this.trySchedule.bind(this);
  offer = this.trySchedule.bind(this);

  release(taskId?: string): void {
    if (taskId) {
      this.runningIds.delete(taskId);
      this.queuedIds.delete(taskId);
    }
  }

  remove(taskId: string): void {
    this.entries = this.entries.filter((entry) => entry.taskId !== taskId);
    this.queuedIds.delete(taskId);
    this.runningIds.delete(taskId);
  }

  private async start(taskId: string, task: () => Promise<unknown>): Promise<unknown> {
    this.activeCount += 1;
    this.runningIds.add(taskId);
    try {
      const result = await task();
      return result;
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.runningIds.delete(taskId);
      this.queuedIds.delete(taskId);
      this.drain();
    }
  }

  private drain(): void {
    while (this.activeCount < this.activeLimit && this.entries.length > 0) {
      const entry = this.entries.shift();
      if (!entry || entry.started) continue;
      entry.started = true;
      this.queuedIds.delete(entry.taskId);
      this.activeCount += 1;
      this.runningIds.add(entry.taskId);
      void (async () => {
        try {
          const result = await entry.run();
          entry.resolve(result);
        } catch (error) {
          entry.reject(error);
        } finally {
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.runningIds.delete(entry.taskId);
          this.drain();
        }
      })();
    }
  }
}

function firstDefined(values: (number | undefined)[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

export type Scheduler = TaskScheduler;
export type SchedulerOptions = SchedulerLimits;
export function createScheduler(options?: number | SchedulerLimits, waiting?: number): TaskScheduler {
  return new TaskScheduler(options, waiting);
}
export function createTaskScheduler(options?: number | SchedulerLimits, waiting?: number): TaskScheduler {
  return new TaskScheduler(options, waiting);
}
export default TaskScheduler;