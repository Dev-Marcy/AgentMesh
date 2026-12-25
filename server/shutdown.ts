export type ShutdownOptions = {
  graceMs: number;
  closeServer: (callback: () => void) => void;
  closeStreams: () => void;
  activeWork: () => Iterable<PromiseLike<unknown>>;
};

export async function waitForActiveWork(
  activeWork: Iterable<PromiseLike<unknown>>,
  graceMs: number
): Promise<boolean> {
  const work = [...activeWork];
  if (work.length === 0) return true;

  return Promise.race([
    Promise.allSettled(work).then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), graceMs)),
  ]);
}

export class ShutdownCoordinator {
  private shutdownPromise: Promise<boolean> | null = null;

  constructor(private readonly options: ShutdownOptions) {}

  shutdown(): Promise<boolean> {
    if (this.shutdownPromise) return this.shutdownPromise;

    this.shutdownPromise = (async () => {
      this.options.closeStreams();
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          resolve();
        };
        const timeout = setTimeout(finish, this.options.graceMs);
        this.options.closeServer(finish);
      });
      return waitForActiveWork(this.options.activeWork(), this.options.graceMs);
    })();

    return this.shutdownPromise;
  }
}

export function installShutdownSignals(
  shutdown: () => Promise<unknown>,
  exit: (code: number) => void
): () => void {
  let requested = false;
  const handler = () => {
    if (requested) return;
    requested = true;
    void shutdown().finally(() => exit(0));
  };

  process.on("SIGTERM", handler);
  process.on("SIGINT", handler);
  return () => {
    process.off("SIGTERM", handler);
    process.off("SIGINT", handler);
  };
}
