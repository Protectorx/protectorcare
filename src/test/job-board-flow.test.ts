import { describe, expect, it } from "vitest";
import { jobBoardError, listingDraftFromRequest } from "@/hooks/use-job-board";

describe("portal request → job board listing", () => {
  it("prefills a service request from its payload", () => {
    expect(listingDraftFromRequest({ request_type: "service", payload: { service: " Community access ", hours: 2 }, message: null }))
      .toEqual({ serviceSummary: "Community access", hoursPerVisit: 2, frequency: null });
  });

  it("falls back to the message, and ignores impossible hours", () => {
    expect(listingDraftFromRequest({ request_type: "service", payload: { hours: 40 }, message: "Garden help" }))
      .toEqual({ serviceSummary: "Garden help", hoursPerVisit: null, frequency: null });
  });

  it("turns extra hours into a weekly listing", () => {
    expect(listingDraftFromRequest({ request_type: "additional_hours", payload: { hours: 3 }, message: null }))
      .toEqual({ serviceSummary: "Extra 3 h/week of support", hoursPerVisit: null, frequency: "weekly" });
  });

  it("explains conversion errors", () => {
    expect(jobBoardError(new Error("already_listed"))).toMatch(/already on the job board/);
  });
});
