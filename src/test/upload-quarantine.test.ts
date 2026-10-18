// E2E #17: a failed "Release (manual review)" names the reason instead of a bare "Couldn't release".
import { describe, expect, it } from "vitest";
import { releaseErrorMessage } from "@/lib/upload-quarantine";

describe("releaseErrorMessage", () => {
  it("maps the server's refusals to plain sentences", () => {
    expect(releaseErrorMessage("forbidden")).toBe("Only an admin can release a quarantined file.");
    expect(releaseErrorMessage("cannot release an infected file")).toBe("This file was flagged by malware scanning and can't be released.");
    expect(releaseErrorMessage("not found")).toBe("This file has no quarantine record, so it can't be released here.");
  });
  it("shows any other server reason rather than hiding it", () => {
    expect(releaseErrorMessage("cannot record this release: the file has no tenant and no platform tenant is configured"))
      .toBe("Couldn't release the file: cannot record this release: the file has no tenant and no platform tenant is configured");
    expect(releaseErrorMessage("")).toBe("Couldn't release the file.");
    expect(releaseErrorMessage(null)).toBe("Couldn't release the file.");
  });
});
