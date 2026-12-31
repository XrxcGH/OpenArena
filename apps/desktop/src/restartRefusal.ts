/**
 * A restart with a restore prepared and the emergency banner up would not run the restore, so it is refused, as the
 * core does for a browser. A core that does not answer refuses nothing: the restart is then the way back.
 * With nobody signed in at the desk, /api/backup does not answer either: the restart goes on, the banner stays, and
 * the core drops the restore.
 */
export async function restartRefusal(origin: string, session: string | undefined, get: typeof fetch = fetch): Promise<string | null> {
  const read = async (path: string) => (await get(`${origin}${path}`, { headers: session ? { cookie: `fs_session=${session}` } : {}, signal: AbortSignal.timeout(5_000) })).json();
  try {
    if (((await read('/api/backup')) as { staged?: { armed?: boolean } | null }).staged?.armed !== true) return null;
    if (!((await read('/api/state')) as { alerts: { emergency: unknown } }).alerts.emergency) return null;
  } catch {
    return null;
  }
  return 'The emergency banner is up. Clear it first, so no screen drops it without someone deciding to.';
}
