/**
 * One queue per source account, inside this process only. A second backend
 * process or a separately running agent that signs with the same account is not
 * coordinated; Horizon then rejects one of the two with `tx_bad_seq`.
 */
const tails = new Map<string, Promise<unknown>>();

export async function withAccountLock<T>(account: string, task: () => Promise<T>): Promise<T> {
  const run = (tails.get(account) ?? Promise.resolve()).then(task);
  // The next caller waits for this one to end, however it ends.
  const tail = run.catch(() => {});
  tails.set(account, tail);
  try {
    return await run;
  } finally {
    if (tails.get(account) === tail) tails.delete(account);
  }
}

/** Stop waiting on a call that never answers, so it cannot block the queue for good. */
export async function withDeadline<T>(call: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Horizon did not answer while ${what}.`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
