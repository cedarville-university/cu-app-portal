import { directoryUnavailable } from "./errors";
/** Bound even adapters which fail to observe their abort signal. */
export async function withDirectoryDeadline<T>(work: (signal: AbortSignal) => Promise<T>, milliseconds: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => work(controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(directoryUnavailable()); }, milliseconds);
      }),
    ]);
  } finally { clearTimeout(timer); controller.abort(); }
}
