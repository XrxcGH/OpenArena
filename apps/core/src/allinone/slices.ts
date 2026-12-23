/** Long work in short slices, so matches, tablets, and robot control keep their turn on the one core thread. */

const SLICE_MS = 8;

/** Null when `stopped` says so before the end. */
export async function runInSlices<T>(steps: Generator<void, T>, stopped: () => boolean = () => false, sliceMs = SLICE_MS): Promise<T | null> {
  while (!stopped()) {
    const until = performance.now() + sliceMs;
    do {
      const step = steps.next();
      if (step.done) return step.value;
    } while (performance.now() < until);
    await new Promise((next) => setImmediate(next));
  }
  return null;
}
