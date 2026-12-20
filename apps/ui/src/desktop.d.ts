/** What the Electron preload exposes. Absent when the UI is opened in a browser. */
interface FieldsideDesktopBridge {
  version: string;
  stop(): Promise<void>;
}

interface Window {
  fieldside?: { desktop?: FieldsideDesktopBridge };
}
