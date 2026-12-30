/**
 * In a browser the Join codes and the pit map print from a tab of their own. A print window
 * blocks the page it opens from, so it must never open from the desk's page,
 * where a match can start and need Stop All while the window is up.
 */

export interface PrintRequest {
  address: string | null;
  fieldId: string;
  /** What the host calls the screen. */
  name: string;
}

export function printTabUrl(address: string, fieldId: string | null, name = ''): string {
  return `/app/?${new URLSearchParams({ print: 'join', address, ...(fieldId ? { field: fieldId } : {}), ...(name ? { name } : {}) }).toString()}`;
}

/** The page this tab was opened to print, or null in every other tab. */
export function printPage(search: string = typeof window === 'undefined' ? '' : (window.location?.search ?? '')): 'join' | 'pits' | 'day' | null {
  const page = new URLSearchParams(search).get('print');
  return page === 'join' || page === 'pits' || page === 'day' ? page : null;
}

export const pitsPrintUrl = (): string => '/app/?print=pits';

export type DaySheet = 'matches' | 'day' | 'playoffs' | 'awards';
export const dayPrintUrl = (sheet: DaySheet): string => `/app/?print=day&sheet=${sheet}`;
/** The sheet of the day plan this tab was opened to print. */
export function daySheet(search: string = typeof window === 'undefined' ? '' : (window.location?.search ?? '')): DaySheet {
  const sheet = new URLSearchParams(search).get('sheet');
  return sheet === 'day' || sheet === 'playoffs' || sheet === 'awards' ? sheet : 'matches';
}

/** The codes this tab was opened to print, or null in every other tab. */
export function printRequest(search: string = typeof window === 'undefined' ? '' : (window.location?.search ?? '')): PrintRequest | null {
  const q = new URLSearchParams(search);
  return q.get('print') === 'join' ? { address: q.get('address'), fieldId: q.get('field') ?? '', name: q.get('name') ?? '' } : null;
}
