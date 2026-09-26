// Global read-only mode. Set true for auditor sessions (read everything, write
// nothing). The mutation chokepoint (migrateMutation) and UI read this so writes
// are blocked app-wide regardless of which screen triggered them.
//
// This is a module-level singleton (not React state) so non-React code paths
// like migrateMutation can consult it. AuthContext keeps it in sync with roles.

let _readOnly = false;
let _guardLoaded = false;

export function setReadOnlyMode(v: boolean): void {
  _readOnly = v;
  // Auditor exports are watermarked: while read-only (a live auditor session) every in-app download is
  // logged and watermarked, or refused if its format can't carry the mark. Loaded lazily so this
  // module stays dependency-free for the mutation chokepoint.
  if (typeof window !== "undefined" && (v || _guardLoaded)) {
    _guardLoaded = true;
    void import("@/lib/auditor-download-guard").then((m) => {
      if (_readOnly) m.installAuditorDownloadGuard();
      else m.uninstallAuditorDownloadGuard();
    });
  }
}

export function isReadOnlyMode(): boolean {
  return _readOnly;
}

export const READ_ONLY_MESSAGE =
  "You have read-only (auditor) access — changes are disabled.";
