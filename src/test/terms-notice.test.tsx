// Board task LEG1, the owner's go-ahead (24 Dec 2026): existing customers get the 30 days' notice section 11 of the
// terms promises (the /terms change note and an in-app notice), and robots.txt blocks AI training crawlers.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const auth = vi.hoisted(() => ({ user: null as null | { id: string; user_metadata: Record<string, unknown> } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: auth.user }) }));

import TermsOfService from "@/pages/TermsOfService";
import { TermsUpdateNotice } from "@/components/TermsUpdateNotice";
import { TERMS_V2_EFFECTIVE_FOR_EXISTING, TERMS_VERSION } from "@/lib/terms";

beforeEach(() => { localStorage.clear(); auth.user = null; });

describe("30 days' notice to existing customers", () => {
  it("the effective date is at least 30 days after the change, and the terms say so", () => {
    const days = (Date.parse(TERMS_V2_EFFECTIVE_FOR_EXISTING) - Date.parse("2026-12-24")) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(30);
    render(<MemoryRouter><TermsOfService /></MemoryRouter>);
    const note = screen.getByTestId("terms-change-notice").textContent ?? "";
    expect(note).toMatch(/If you accepted an earlier version of these terms, section 6 applies to you from 1 February 2027/);
    expect(note).toMatch(/at least 30 days after we tell you/);
    expect(note).toMatch(/If you sign up from 24 December 2026, it applies from sign-up/);
  });

  it("a login that accepted an earlier version sees the in-app notice until it dismisses it", () => {
    auth.user = { id: "u1", user_metadata: { terms_version: "v1" } };
    const { unmount } = render(<MemoryRouter><TermsUpdateNotice /></MemoryRouter>);
    const n = screen.getByTestId("terms-update-notice");
    expect(n.textContent).toMatch(/applies to your organisation from 1 February 2027/);
    expect(screen.getByRole("link", { name: "Read the change" }).getAttribute("href")).toBe("/terms#intellectual-property");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss the terms notice" }));
    expect(screen.queryByTestId("terms-update-notice")).toBeNull();
    unmount();
    render(<MemoryRouter><TermsUpdateNotice /></MemoryRouter>);
    expect(screen.queryByTestId("terms-update-notice")).toBeNull(); // stays dismissed for that login
  });

  it("an invited member with no recorded version sees it; a new sign-up on this version does not", () => {
    auth.user = { id: "u2", user_metadata: {} };
    const { unmount } = render(<MemoryRouter><TermsUpdateNotice /></MemoryRouter>);
    expect(screen.getByTestId("terms-update-notice")).toBeTruthy();
    unmount();
    auth.user = { id: "u3", user_metadata: { terms_version: TERMS_VERSION } };
    render(<MemoryRouter><TermsUpdateNotice /></MemoryRouter>);
    expect(screen.queryByTestId("terms-update-notice")).toBeNull();
  });

  it("is shown in the back office layout, and sign-up records this version", () => {
    expect(readFileSync(join(process.cwd(), "src/components/AppLayout.tsx"), "utf8")).toContain("<TermsUpdateNotice />");
    const signup = readFileSync(join(process.cwd(), "src/pages/Signup.tsx"), "utf8");
    expect(signup).toContain('import { TERMS_VERSION } from "@/lib/terms";');
    expect(signup).toContain("terms_version: TERMS_VERSION");
  });
});

describe("robots.txt", () => {
  const robots = readFileSync(join(process.cwd(), "public/robots.txt"), "utf8");
  const groups = robots.split(/\n\s*\n/).map((g) => g.split("\n").filter((l) => !l.startsWith("#")).join("\n"));
  it("shuts out each AI training crawler with its own group", () => {
    for (const bot of ["GPTBot", "ClaudeBot", "Google-Extended", "Applebot-Extended", "CCBot", "meta-externalagent"]) {
      expect(groups.some((g) => g.includes(`User-agent: ${bot}`) && /\nDisallow: \/\s*$/.test(g)), bot).toBe(true);
    }
  });
  it("keeps the public pages open to everyone else", () => {
    const star = groups.find((g) => g.includes("User-agent: *"))!;
    for (const line of ["Allow: /$", "Allow: /pricing", "Allow: /knowledge", "Disallow: /dashboard"]) expect(star).toContain(line);
    expect(star).not.toMatch(/\nDisallow: \/\s*$/m);
    expect(robots).toContain("Sitemap: https://prtcas.com.au/sitemap.xml");
  });
});
