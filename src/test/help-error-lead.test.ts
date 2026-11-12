// search.ts guideErrorLead / errorMessageParts: when a guide card leads with one of its error messages, and
// how a message with {placeholders} reads. Design §3.3: "When the match came from an error, lead with that
// error's meaning and fix" — but never claim the person saw a message they only described.
import { describe, expect, it } from "vitest";
import { errorMessageParts, guideErrorLead, searchGuides } from "@/lib/help/search";
import type { HelpGuide } from "@/lib/help/guide-types";

const guide = (o: Partial<HelpGuide>): HelpGuide => ({
  id: "g", version: 1, title: "Roster a shift", summary: "Put a worker on a shift.", keywords: ["roster", "shift"], roles: ["manager"],
  modules: [], surface: "desktop", route: "/schedule", steps: [{ text: "Open the schedule." }], checks: [], ...o,
});

const roster = guide({
  errors: [
    { message: "Cannot roster this worker", meaning: "short", fix: "x" },
    { message: "Cannot roster this worker on that date: {reason}.", meaning: "long", fix: "x" },
    { message: "Insufficient funding: this shift ({cost}) exceeds the remaining budget", meaning: "funding", fix: "x" },
  ],
});

describe("guideErrorLead", () => {
  it("a message pasted word for word leads, as the message the person saw — the longer exact message beats one inside it", () => {
    expect(guideErrorLead("Cannot roster this worker on that date: screening expired", roster)).toEqual({ error: roster.errors![1], verbatim: true });
    expect(guideErrorLead("it says cannot roster this worker", roster)).toEqual({ error: roster.errors![0], verbatim: true });
  });

  it("a guide found only through an error leads with it, without claiming the person saw it", () => {
    expect(searchGuides("insufficient funding", [roster]).map((m) => m.guide.id)).toEqual(["g"]);
    expect(guideErrorLead("insufficient funding", roster)).toEqual({ error: roster.errors![2], verbatim: false });
  });

  it("when the guide's own words match, nothing leads — even if an error shares those words", () => {
    expect(guideErrorLead("how do I roster a worker", roster)).toBeNull();
    expect(guideErrorLead("roster a shift", roster)).toBeNull();
  });

  it("a short message the person only described is never 'the message you saw'", () => {
    const module = guide({ title: "Switch on a module", keywords: ["enable module"], summary: "Turn a module on.", errors: [{ message: "{Module} is not switched on", meaning: "m", fix: "x" }] });
    const lead = guideErrorLead("why is the reports module not switched on", module);
    expect(lead?.verbatim ?? false).toBe(false);
    // Typed exactly, it is quoted.
    expect(guideErrorLead("Reports is not switched on", module)?.verbatim).toBe(true);
  });

  it("a one-word message is never quoted, and words that are only filler never lead", () => {
    const g = guide({ title: "Upload a file", keywords: ["upload"], summary: "Add a document.", errors: [{ message: "Error", meaning: "m", fix: "x" }, { message: "Turn it on first", meaning: "n", fix: "x" }] });
    expect(guideErrorLead("error", g)).toEqual({ error: g.errors![0], verbatim: false });
    expect(guideErrorLead("turn on", g)).toBeNull(); // only generic verbs in common
    expect(guideErrorLead("", g)).toBeNull();
    expect(guideErrorLead("anything", guide({}))).toBeNull(); // no errors
  });
});

describe("errorMessageParts", () => {
  const read = (m: string) => errorMessageParts(m).map((p) => ("text" in p ? p.text : "…")).join("");

  it("a run of placeholders and their separators is one '…', and a full stop straight after one is dropped", () => {
    expect(read("The worker already has {shift} {start}–{end} on {date} — the hours overlap")).toBe("The worker already has … on … — the hours overlap");
    expect(read("Cannot roster this worker on that date: {reason}.")).toBe("Cannot roster this worker on that date: …");
    expect(read("{Module} is not switched on")).toBe("… is not switched on");
    expect(read("No placeholders here.")).toBe("No placeholders here.");
  });
});

describe("fix round 2: quotes, truncated pastes and how much of the question an error must cover", () => {
  const long = guide({ errors: [{ message: "Cannot roster this worker on that date: {reason}.", meaning: "long", fix: "x" }] });

  it("a truncated paste (the opening words) leads, without claiming the whole message was seen", () => {
    expect(guideErrorLead("Cannot roster this worker", long)).toEqual({ error: long.errors![0], verbatim: false });
    expect(guideErrorLead("I get the error cannot roster this worker on", long)).toEqual({ error: long.errors![0], verbatim: false });
    expect(guideErrorLead("cannot roster", long)).toBeNull(); // two words is not a paste; and the title matches
  });

  it("word for word means in order, and the message is most of what was typed", () => {
    const msg = guide({ title: "Upload a file", keywords: ["upload"], summary: "Add a document.",
      errors: [{ message: "The file {name} is too large for upload", meaning: "m", fix: "x" }] });
    expect(guideErrorLead("The file report.pdf is too large for upload", msg)?.verbatim).toBe(true);
    expect(guideErrorLead("is too large for upload the file", msg)?.verbatim ?? false).toBe(false); // out of order
    // A long sentence that happens to contain the fixed text is a description, not a quote.
    expect(guideErrorLead("my manager says that when I try it the file x is too large for upload so what can we do today", msg)?.verbatim ?? false).toBe(false);
  });

  it("matched only through an error: its words must cover at least half the question", () => {
    const g = guide({ title: "Upload a file", keywords: ["upload"], summary: "Add a document.",
      errors: [{ message: "Insufficient funding: this shift exceeds the remaining budget", meaning: "m", fix: "x" }] });
    expect(guideErrorLead("insufficient funding", g)?.verbatim).toBe(false);
    expect(guideErrorLead("budget question about a participant next month", g)).toBeNull(); // 1 word of 6
  });

  it("quoteOnly: a card found another way leads only with a quote", () => {
    expect(guideErrorLead("insufficient funding", roster, { quoteOnly: true })).toBeNull();
    expect(guideErrorLead("Cannot roster this worker on that date: screening", roster, { quoteOnly: true })?.verbatim).toBe(true);
  });

  it("typos are corrected against the guide's own words, as searchGuides corrects them", () => {
    expect(guideErrorLead("insuficient fundng", roster)).toEqual({ error: roster.errors![2], verbatim: false });
  });

  it("a full stop after a placeholder is dropped only when it ends the message", () => {
    const read = (m: string) => errorMessageParts(m).map((p) => ("text" in p ? p.text : "…")).join("");
    expect(read("Paid on {date}. Check the remittance.")).toBe("Paid on …. Check the remittance.");
    expect(read("Paid on {date}.")).toBe("Paid on …");
  });
});
