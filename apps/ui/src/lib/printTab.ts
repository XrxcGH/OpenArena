/**
 * In a browser the Join codes print from a tab of their own. A print window
 * blocks the page it opens from, so it must never open from the desk's page,
 * where a match can start and need Stop All while the window is up.
 */

export interface PrintRequest {
  address: string | null;
  fieldId: string;
}

export function printTabUrl(address: string, fieldId: string | null): string {
  return `/app/?${new URLSearchParams({ print: 'join', address, ...(fieldId ? { field: fieldId } : {}) }).toString()}`;
}

/** The codes this tab was opened to print, or null in every other tab. */
export function printRequest(search: string = typeof window === 'undefined' ? '' : (window.location?.search ?? '')): PrintRequest | null {
  const q = new URLSearchParams(search);
  return q.get('print') === 'join' ? { address: q.get('address'), fieldId: q.get('field') ?? '' } : null;
}
