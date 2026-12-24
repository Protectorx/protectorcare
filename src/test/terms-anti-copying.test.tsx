// Board task LEG1: the terms forbid copying, scraping, automated access and reverse engineering (the software terms
// at /terms and the website terms at /terms-and-conditions), sign-up and both footers link to them, the footers carry
// the copyright notice, and the repository carries an all-rights-reserved notice.
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: vi.fn(async () => ({ data: null, error: null })) } },
}));
// Radix Checkbox measures itself; jsdom has no ResizeObserver.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}

import TermsOfService from "@/pages/TermsOfService";
import Signup from "@/pages/Signup";
import { LandingFooter } from "@/components/landing/LandingFooter";
import { PUBLIC_PAGES } from "@/content/publicPages";

const year = String(new Date().getFullYear());

describe("software terms (/terms)", () => {
  it("has a clause against copying, scraping, automated access and reverse engineering", () => {
    render(<MemoryRouter><TermsOfService /></MemoryRouter>);
    const heading = screen.getByRole("heading", { name: /^6\. Intellectual Property, Copying, Scraping and Reverse Engineering$/ });
    const section = heading.closest("section")!;
    expect(section.id).toBe("intellectual-property");
    const text = section.textContent ?? "";
    for (const words of [/copy, reproduce/, /scrape, crawl, harvest or data-mine/, /bots, scripts or other automated means/,
      /reverse engineer, decompile or disassemble/, /train a competing product/, /proprietary notice/, /rate limit/]) {
      expect(text).toMatch(words);
    }
    // the automated-access ban leaves room for the API we offer
    expect(text).toMatch(/except through the interfaces and API keys we provide/);
  });

  it("keeps the sections numbered in order, and the cross-references point at the right ones", () => {
    render(<MemoryRouter><TermsOfService /></MemoryRouter>);
    const numbers = screen.getAllByRole("heading", { level: 2 }).map((h) => Number(h.textContent!.split(".")[0]));
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, i) => i + 1));
    expect(screen.getByRole("heading", { name: /^7\. Data Ownership$/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /^10\. Termination$/ })).toBeInTheDocument();
    const clause = screen.getByRole("heading", { name: /^6\./ }).closest("section")!.textContent ?? "";
    expect(clause).toMatch(/your own data \(section 7\)/);
    expect(clause).toMatch(/under section 10/);
  });
});

describe("website terms (/terms-and-conditions)", () => {
  const page = PUBLIC_PAGES["terms-and-conditions"];
  const text = JSON.stringify(page);
  it("forbids copying, scraping, model training and reverse engineering, and lets search engines index", () => {
    expect(page.sections.map((s) => s.heading)).toEqual(expect.arrayContaining(["Using this website", "Copying, scraping and automated access"]));
    for (const words of [/republish, sell or distribute/, /scrape, crawl, harvest or data-mine/, /train a machine-learning model/,
      /reverse engineer, decompile or disassemble/, /frame or mirror/]) {
      expect(text).toMatch(words);
    }
    expect(text).toMatch(/search engines may index the pages our robots.txt file allows/);
    expect(text).toMatch(/personal, non-commercial use/);
  });
});

describe("links and notices", () => {
  it("sign-up links its agreement to the terms of service", () => {
    render(<MemoryRouter><Signup /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
  });

  it("the software site's footer links the terms and carries the copyright notice", () => {
    render(<MemoryRouter><LandingFooter /></MemoryRouter>);
    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
    expect(footer.textContent).toContain(`© ${year} Protector & Care Advocacy Services Pty Ltd (ProtectorCare). All rights reserved.`);
  });

  it("the public site's footer keeps its terms link and copyright notice", () => {
    const src = readFileSync(join(process.cwd(), "src/components/public/PublicLayout.tsx"), "utf8");
    expect(src).toContain('{ to: "/terms-and-conditions", label: "Terms" }');
    expect(src).toContain("© {new Date().getFullYear()} Protector &amp; Care Advocacy Services Pty Ltd. All rights reserved.");
  });

  it("the repository says all rights are reserved, and the package is not open source", () => {
    const notice = join(process.cwd(), "COPYRIGHT");
    expect(existsSync(notice)).toBe(true);
    const text = readFileSync(notice, "utf8");
    expect(text).toMatch(/^Copyright \(c\) \d{4} Protector & Care Advocacy Services Pty Ltd/);
    expect(text).toContain("All rights reserved.");
    expect(JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")).license).toBe("UNLICENSED");
  });
});
