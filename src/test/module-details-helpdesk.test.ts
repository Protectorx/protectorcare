// App Store copy for the Helpdesk module (W9, AI-12): it lists only what the desk does. Each listed
// feature is tied to the code that provides it, and the features it never had (satisfaction surveys, a
// knowledge-base link, routing rules, a severity field) stay off the list.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getModuleDetails } from "@/lib/module-details";
import { MODULE_REGISTRY } from "@/lib/modules";

const read = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8");
const helpdesk = MODULE_REGISTRY.find((m) => m.id === "helpdesk")!;
const details = getModuleDetails(helpdesk);

// Feature → where it is implemented (file, text that must be there).
const EVIDENCE: Record<string, Array<[file: string, text: RegExp]>> = {
  "Requests from workers, participants and families in their own apps": [
    ["src/components/WorkerSupportTickets.tsx", /useRaiseTicket\(/],
    ["src/pages/mobile/portal/Help.tsx", /useRaiseTicket\(/],
  ],
  "Log phone, email and in-person requests for someone": [
    ["src/pages/Helpdesk.tsx", /Log a request/],
    ["supabase/migrations/20260930050000_helpdesk.sql", /channel in \('portal','app','phone','email','in_person'\)/],
  ],
  "Assign requests to a manager or admin": [
    ["src/lib/helpdesk.ts", /invalid_assignee: "Only managers and admins of this organisation can be assigned\."/],
  ],
  "Priorities with first-response targets and overdue flags": [
    ["supabase/migrations/20260930050000_helpdesk.sql", /_helpdesk_target_hours/],
    ["src/lib/helpdesk.ts", /response_overdue/],
  ],
  "Internal notes the requester never sees": [["src/pages/Helpdesk.tsx", /Internal note — only your team sees this/]],
  "Laya suggests a category and priority (when Laya is on for Helpdesk)": [["src/components/laya/HelpdeskLayaPanel.tsx", /suggested category and \(raise-only\) priority/]],
};

describe("App Store: Helpdesk", () => {
  it("lists no feature the desk doesn't have", () => {
    const all = [...details.features, details.longDescription].join(" | ");
    expect(all).not.toMatch(/satisfaction|survey|knowledge base|routing rule|auto-rout|automated routing|severity/i);
  });

  it("every listed feature is backed by code", () => {
    expect(details.features.slice().sort()).toEqual(Object.keys(EVIDENCE).sort());
    for (const [feature, checks] of Object.entries(EVIDENCE)) {
      for (const [file, text] of checks) expect(read(file), `${feature} — ${file}`).toMatch(text);
    }
  });
});
