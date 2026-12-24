// Which routes this core has. They are read from the built core itself, so
// asking never does anything to the event.

/** Every route named in the text of a core. */
export function routesIn(text) {
  return [...new Set([...text.matchAll(/["'`](\/api\/[A-Za-z0-9/_-]+)["'`*]/g)].map((m) => m[1]).concat([...text.matchAll(/route\d*\(\s*["']([a-z-]+)["']/g)].map((m) => `/api/pits/${m[1]}`)))];
}

/** Whether the core has a step's route. A step that names none is always possible. */
export function has(routes, needs) {
  if (!needs) return true;
  // One prefix route holds every robot action, so an action is there when its prefix is.
  if (typeof needs === 'string') return routes.some((r) => r === needs || (needs.startsWith('/api/robot/') && r.startsWith('/api/robot')));
  return routes.some((r) => needs.test(r));
}
