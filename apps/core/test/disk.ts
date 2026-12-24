/** A test's faults in the calls of node:fs that wait (writeSync, fsyncSync and so on), for the ones that do not wait too: the core uses both. */

type Fs = typeof import('node:fs');
type Done = (err: unknown, value?: unknown) => void;

export function laterToo(fs: Fs, faults: Record<string, unknown>): Fs {
  const later: Record<string, unknown> = {};
  for (const name of ['write', 'fsync', 'truncate', 'open', 'rename', 'readFile'] as const) {
    const sync = faults[`${name}Sync`] as ((...args: unknown[]) => unknown) | undefined;
    if (!sync) continue;
    later[name] = (...args: unknown[]) => {
      const done = args.pop() as Done;
      let value: unknown;
      try {
        value = sync(...args);
      } catch (err) {
        return void setImmediate(done, err);
      }
      setImmediate(done, null, value);
    };
  }
  return { ...fs, ...faults, ...later } as Fs;
}
