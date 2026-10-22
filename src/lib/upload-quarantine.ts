// Upload quarantine (upload_scans + release_quarantined_upload) — user-facing wording.

/**
 * What a reviewer is told when "Release (manual review)" fails. The server's reason is shown rather
 * than a generic "couldn't release" (E2E #17 hid a constraint failure behind exactly that).
 */
export function releaseErrorMessage(serverMessage: string | null | undefined): string {
  const m = (serverMessage ?? "").trim();
  if (/forbidden/i.test(m)) return "Only an admin can release a quarantined file.";
  if (/infected/i.test(m)) return "This file was flagged by malware scanning and can't be released.";
  if (/^not found$/i.test(m)) return "This file has no quarantine record, so it can't be released here.";
  return m ? `Couldn't release the file: ${m}` : "Couldn't release the file.";
}
