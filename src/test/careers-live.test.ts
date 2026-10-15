// Careers page reads live Recruitment positions (owner decision 1 Oct): pure helpers behind the public
// listing, the apply form and the Recruitment screen's "is it on the careers page?" badge.
import { describe, expect, it } from "vitest";
import {
  careersError, careersPath, departmentsOf, employmentTypeLabel, filterPositions, isListedPublicly,
  positionApplicationForm, recruitmentError, type CareerPosition,
} from "@/lib/careers";
import { submitErrorMessage } from "@/lib/submitForm";

const pos = (o: Partial<CareerPosition>): CareerPosition => ({
  id: "x", title: "Support Worker", department: null, description: null, requirements: null, employment_type: "casual",
  location: null, closes_at: null, published_at: null, ...o,
});

describe("public listing helpers", () => {
  const list = [
    pos({ id: "1", title: "Support Worker", department: "Care", location: "Parramatta" }),
    pos({ id: "2", title: "Payroll Officer", department: "Finance", employment_type: "full_time" }),
    pos({ id: "3", title: "Coordinator", department: "Care", location: "Remote" }),
  ];
  it("filters by text across title, team, location and type, and by department", () => {
    expect(filterPositions(list, "remote", "all").map((p) => p.id)).toEqual(["3"]);
    expect(filterPositions(list, "full time", "all").map((p) => p.id)).toEqual(["2"]);
    expect(filterPositions(list, "", "Care").map((p) => p.id)).toEqual(["1", "3"]);
    expect(filterPositions(list, "payroll", "Care")).toEqual([]);
  });
  it("lists departments once, sorted", () => {
    expect(departmentsOf(list)).toEqual(["Care", "Finance"]);
  });
  it("links the platform listing bare and other organisations by slug", () => {
    expect(careersPath({ slug: "prtcas", is_platform: true })).toBe("/jobs/listings");
    expect(careersPath({ slug: "acme care", is_platform: false })).toBe("/jobs/listings?org=acme%20care");
    expect(careersPath(null)).toBe("/jobs/listings");
  });
  it("labels employment types", () => {
    expect(employmentTypeLabel("fixed_term")).toBe("Fixed term");
    expect(employmentTypeLabel("seasonal_role")).toBe("seasonal role");
  });
  it("never reads a load failure as 'no roles'", () => {
    expect(careersError("org_not_found")).toMatch(/couldn't find/);
    expect(careersError("fetch failed")).toMatch(/couldn't load/);
  });
});

describe("apply form", () => {
  it("submits a job_application carrying the position id and title", () => {
    const f = positionApplicationForm({ id: "11111111-1111-1111-1111-111111111111", title: "Quality Officer", orgName: "Acme Care" });
    expect(f.type).toBe("job_application");
    expect(f.fields.find((x) => x.name === "position_id")).toMatchObject({ defaultValue: "11111111-1111-1111-1111-111111111111", hidden: true });
    expect(f.fields.find((x) => x.name === "applying_for")).toMatchObject({ defaultValue: "Quality Officer", hidden: true });
    expect(f.fields.filter((x) => x.required).map((x) => x.name)).toEqual(["name", "email", "message"]);
    expect(f.successMessage).toMatch(/Acme Care/);
  });
  it("tells an applicant plainly when the role closed meanwhile", () => {
    expect(submitErrorMessage("position_closed")).toMatch(/closed or been filled/);
  });
});

describe("Recruitment screen", () => {
  it("knows whether a position is on the careers page", () => {
    const today = "2026-10-01";
    expect(isListedPublicly({ is_published: true, status: "open", closes_at: null }, today)).toBe(true);
    expect(isListedPublicly({ is_published: true, status: "open", closes_at: "2026-10-01" }, today)).toBe(true);
    expect(isListedPublicly({ is_published: true, status: "open", closes_at: "2026-09-30" }, today)).toBe(false);
    expect(isListedPublicly({ is_published: false, status: "open" }, today)).toBe(false);
    expect(isListedPublicly({ is_published: true, status: "closed" }, today)).toBe(false);
    expect(isListedPublicly({ is_published: true, status: "open", deleted_at: "2026-09-01" }, today)).toBe(false);
  });
  it("explains refusals", () => {
    expect(recruitmentError("not_authorised")).toMatch(/admins and managers/);
    expect(recruitmentError("description_required_to_publish")).toMatch(/before publishing/);
  });
});
