/** The text of a CSV file. A plain CSV from Excel is windows-1252, so that is read when the bytes are not UTF-8. */
export function csvText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
