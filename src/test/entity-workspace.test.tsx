import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { EntityWorkspaceLayout } from "@/components/workspace/EntityWorkspaceLayout";
import { entitySections, resolveEntitySection } from "@/lib/entity-sections";

vi.mock("@/components/NotificationCenter", () => ({ NotificationCenter: () => null }));

describe("entitySections", () => {
  it("gives a support coordinator the coordination sections and no plan-management ones", () => {
    const ids = entitySections({ hasSC: true, hasPM: false, pmAdmin: false, owner: false }).map((s) => s.id);
    expect(ids).toEqual(["overview", "rfs", "participants", "job-board", "budgets", "goals", "notes", "reports", "providers", "agreements", "onboarding", "approvals", "billing", "organisation"]);
  });
  it("gives a plan manager the design's sections in the design's order", () => {
    const ids = entitySections({ hasSC: false, hasPM: true, pmAdmin: true, owner: true }).map((s) => s.id);
    expect(ids).toEqual(["pmonboard", "invoices", "claims", "validation", "submissions", "rejections", "remittance", "risk", "statements", "organisation", "team"]);
  });
  it("gives a plain plan-management member the claims board and statements only", () => {
    const ids = entitySections({ hasSC: false, hasPM: true, pmAdmin: false, owner: false }).map((s) => s.id);
    expect(ids).toEqual(["claims", "statements", "organisation"]);
  });
  it("falls back to the first section for an unknown or forbidden ?s=, and follows moved sections", () => {
    const caps = { hasSC: false, hasPM: true, pmAdmin: false, owner: false };
    expect(resolveEntitySection("job-board", caps).id).toBe("claims");
    expect(resolveEntitySection(null, caps).id).toBe("claims");
    const admin = { hasSC: false, hasPM: true, pmAdmin: true, owner: false };
    expect(resolveEntitySection("payments", admin).id).toBe("remittance");
    expect(resolveEntitySection("ndia", admin).id).toBe("submissions");
  });
});

describe("EntityWorkspaceLayout", () => {
  const sections = entitySections({ hasSC: true, hasPM: false, pmAdmin: false, owner: true });

  it("renders brand, role, grouped nav and marks the active section", () => {
    render(
      <EntityWorkspaceLayout brandName="Harbour SC" roleTitle="Support Coordination" userName="Grace Kim" userOrg="Harbour SC · owner"
        sections={sections} active="budgets" onSelect={() => {}} onSignOut={() => {}}>
        <p>body</p>
      </EntityWorkspaceLayout>,
    );
    expect(screen.getAllByText("Harbour SC").length).toBe(2); // rail + phone strip
    expect(screen.getByText("Support Coordination")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Plan & budgets" })).toHaveAttribute("aria-current", "page");
    // First group runs unlabelled under the role title (design); later groups keep their label.
    expect(screen.queryByText("Coordination")).not.toBeInTheDocument();
    expect(screen.getByText("Finance")).toBeInTheDocument();
    expect(screen.getByText("body")).toBeInTheDocument();
  });

  it("shows sidebar badges", () => {
    render(
      <EntityWorkspaceLayout brandName="B" roleTitle="R" userName="U" userOrg="O" sections={sections} active="overview" onSelect={() => {}} onSignOut={() => {}}
        badges={{ rfs: "2", budgets: "" }}>
        <p />
      </EntityWorkspaceLayout>,
    );
    expect(screen.getByRole("button", { name: /^RFS inbox\s*2$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Plan & budgets" })).toBeInTheDocument();
  });

  it("selects a section from the rail and from the phone picker", () => {
    const onSelect = vi.fn();
    render(
      <EntityWorkspaceLayout brandName="B" roleTitle="R" userName="U" userOrg="O" sections={sections} active="overview" onSelect={onSelect} onSignOut={() => {}}>
        <p />
      </EntityWorkspaceLayout>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Case notes" }));
    fireEvent.change(screen.getByLabelText("Section"), { target: { value: "providers" } });
    expect(onSelect.mock.calls).toEqual([["notes"], ["providers"]]);
  });
});

describe("EntityWorkspaceLayout badges", () => {
  it("shows a section's badge as an accent tag", () => {
    const sections = entitySections({ hasSC: false, hasPM: true, pmAdmin: true, owner: false });
    render(
      <EntityWorkspaceLayout brandName="Precision PM" roleTitle="Plan Management" userName="Priya" userOrg="Precision PM · owner"
        sections={sections} active="claims" onSelect={() => {}} onSignOut={() => {}} badges={{ invoices: "2", risk: "1" }}>
        <p />
      </EntityWorkspaceLayout>,
    );
    expect(screen.getByRole("button", { name: "Invoice intake 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Risk review 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Validation" })).toBeInTheDocument();
  });
});
