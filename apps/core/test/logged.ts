import type { RunningCore } from '../src/core.js';

/** The log with the lines that wait for the disk. A stop, the end of a match and an emergency act first and are written after, so on a slow disk the answer comes before the line is in the log. */
export const logged = (core: RunningCore) => [...core.log.events, ...core.log.held];
