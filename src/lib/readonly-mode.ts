// Global read-only mode. Set true for auditor sessions (read everything, write
// nothing). The mutation chokepoint (migrateMutation) and UI read this so writes
// are blocked app-wide regardless of which screen triggered them.
//
// This is a module-level singleton (not React state) so non-React code paths
// like migrateMutation can consult it. AuthContext keeps it in sync with roles.

let _readOnly = false;

export function setReadOnlyMode(v: boolean): void {
  _readOnly = v;
}

export function isReadOnlyMode(): boolean {
  return _readOnly;
}

export const READ_ONLY_MESSAGE =
  "You have read-only (auditor) access — changes are disabled.";
