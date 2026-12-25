// search.ts guideErrorLead / errorMessageParts: when a guide card leads with one of its error messages, and
// how a message with {placeholders} reads. Design §3.3: "When the match came from an error, lead with that
// error's meaning and fix" — but never claim the person saw a message they only described.
import { describe, expect, it } from "vitest";
import { errorMessageParts, guideErrorLead, searchGuides } from "@/lib/help/search";
import { HELP_GUIDES } from "@/lib/help/guides";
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
    expect(guideErrorLead("error", g)).toBeNull(); // one word is neither the message nor a piece of it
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

describe("fix round 2: only a quote leads — the whole message, or a piece of it", () => {
  const long = guide({ errors: [{ message: "Cannot roster this worker on that date: {reason}.", meaning: "long", fix: "x" }] });

  it("a piece of the message (a truncated paste, or words from its middle) leads, without claiming the whole message was seen", () => {
    expect(guideErrorLead("Cannot roster this worker", long)).toEqual({ error: long.errors![0], verbatim: false });
    expect(guideErrorLead("I get the error cannot roster this worker on", long)).toEqual({ error: long.errors![0], verbatim: false });
    expect(guideErrorLead("this worker on that date", long)).toEqual({ error: long.errors![0], verbatim: false });
    // A piece needs a meaningful word: stock words alone ("cannot", "this") are in every other message.
    expect(guideErrorLead("cannot this", long)).toBeNull();
  });

  it("sharing words with a message is not quoting it: plain how-to questions never lead", () => {
    const shift = guide({ errors: [{ message: "The worker already has {shift} {start}–{end} on {date} — the hours overlap", meaning: "o", fix: "x" },
      { message: "Cannot roster this worker on that date: {reason}.", meaning: "r", fix: "x" }] });
    for (const q of ["what time does a shift start", "move a shift to another date on the calendar", "how do I change the date on the calendar",
                     "schedule a booking at a time when both workers are free", "how do I roster a worker"]) {
      expect(guideErrorLead(q, shift), q).toBeNull();
    }
    expect(guideErrorLead("the hours overlap", shift)).toEqual({ error: shift.errors![0], verbatim: false });
  });

  it("word for word means in order, and the message is most of what was typed", () => {
    const msg = guide({ title: "Upload a file", keywords: ["upload"], summary: "Add a document.",
      errors: [{ message: "The file {name} is too large for upload", meaning: "m", fix: "x" }] });
    expect(guideErrorLead("The file report.pdf is too large for upload", msg)?.verbatim).toBe(true);
    expect(guideErrorLead("is too large for upload the file", msg)?.verbatim ?? false).toBe(false); // out of order
    // A long sentence that happens to contain the fixed text is a description, not a quote.
    expect(guideErrorLead("my manager says that when I try it the file x is too large for upload so what can we do today", msg)?.verbatim ?? false).toBe(false);
  });

  it("the longer message wins when a pasted message contains a shorter one", () => {
    expect(guideErrorLead("Cannot roster this worker on that date: screening", roster)?.error).toBe(roster.errors![1]);
  });

  it("a mistyped or paraphrased message doesn't lead (it is still listed on the card) — typos never flip it", () => {
    expect(guideErrorLead("insuficient fundng", roster)).toBeNull();
    expect(guideErrorLead("it says not enough funding", roster)).toBeNull();
  });

  it("a piece made only of stock words ('on this', 'cannot') is no sign of a message", () => {
    const g = guide({ errors: [{ message: "Cannot uninstall: {modules} depend on this module", meaning: "u", fix: "x" }] });
    expect(guideErrorLead("on this", g)).toBeNull();
    expect(guideErrorLead("depend on this module", g)).toEqual({ error: g.errors![0], verbatim: false });
  });

  it("when two messages are both quoted word for word, the longer one (the one pasted) leads", () => {
    const g = guide({ errors: [{ message: "Cannot roster this worker", meaning: "short", fix: "x" }, { message: "Cannot roster this worker today", meaning: "long", fix: "x" }] });
    expect(guideErrorLead("Cannot roster this worker today", g)).toEqual({ error: g.errors![1], verbatim: true });
  });

  it("a two-word message typed exactly leads, but is never claimed as 'the message you saw' (3 words needed)", () => {
    const g = guide({ errors: [{ message: "Not allowed", meaning: "n", fix: "x" }] });
    expect(guideErrorLead("Not allowed", g)).toEqual({ error: g.errors![0], verbatim: false });
  });

  it("a full stop after a placeholder is dropped only when it ends the message", () => {
    const read = (m: string) => errorMessageParts(m).map((p) => ("text" in p ? p.text : "…")).join("");
    expect(read("Paid on {date}. Check the remittance.")).toBe("Paid on …. Check the remittance.");
    expect(read("Paid on {date}.")).toBe("Paid on …");
  });
});

describe("fix round 3: what the app really shows, pasted whole, leads its card", () => {
  const real = (id: string) => HELP_GUIDES.find((g) => g.id === id)!;
  const createShift = real("create-shift");
  const enableModule = real("enable-module");
  const msg = (g: HelpGuide, start: string) => g.errors!.find((e) => e.message.startsWith(start))!;
  // The three reasons worker_compliance_gap gives (20260907120000_phaseC4_screening_state_machine.sql), as
  // ShiftFormDialog shows them: "Cannot roster this worker on that date: {reason}."
  const REASONS = [
    "the worker's NDIS screening clearance is barred, suspended, excluded or expired",
    "a required screening/compliance document is missing, invalid or expired",
    "no verified NDIS worker-screening record on file (this organisation requires one before rostering)",
  ];

  it("the full roster message, with each real reason, is the message you saw — with or without a lead-in", () => {
    for (const reason of REASONS) {
      const shown = `Cannot roster this worker on that date: ${reason}.`;
      expect(guideErrorLead(shown, createShift), shown).toEqual({ error: msg(createShift, "Cannot roster"), verbatim: true });
      expect(guideErrorLead(`I get the error ${shown}`, createShift)?.verbatim, reason).toBe(true);
    }
  });

  it("a module-off page title with a three- to five-word module name is the message you saw", () => {
    for (const name of ["NDIS Funding Periods", "AI Form Generation", "MCP / AI Connection", "SIL Homes & Roster of Care"]) {
      expect(guideErrorLead(`${name} is not switched on`, enableModule), name).toEqual({ error: msg(enableModule, "{Module}"), verbatim: true });
    }
  });

  it("'Cannot uninstall' naming several modules is the message you saw", () => {
    const shown = "Cannot uninstall: NDIS Funding Periods, AI Form Generation, SIL Homes & Roster of Care depend on this module";
    expect(guideErrorLead(shown, enableModule)).toEqual({ error: msg(enableModule, "Cannot uninstall"), verbatim: true });
  });

  it("the first sentence of the overlap message (cut off after its placeholders) leads as 'if you saw this message'", () => {
    const overlap = msg(createShift, "The worker already has");
    const first = "The worker already has Jane Smith 9:00 AM–5:00 PM on Mon 12 Nov — the hours overlap.";
    expect(guideErrorLead(first, createShift)).toEqual({ error: overlap, verbatim: false });
    expect(guideErrorLead("The worker already has Jane Smith 9:00 AM–5:00 PM", createShift)).toEqual({ error: overlap, verbatim: false });
    // The whole message, pasted, is the message you saw.
    const whole = `${first} A worker can only be on one shift at a time (group activities may overlap only when both shifts bill a group-activity item).`;
    expect(guideErrorLead(whole, createShift)).toEqual({ error: overlap, verbatim: true });
  });

  it("placeholder words have a limit: a long story around a message is still a description", () => {
    const story = "Cannot roster this worker on that date: " + "and then my manager rang me about it and we both tried again twice later and it still says the same thing so what now".repeat(1);
    expect(guideErrorLead(story, createShift)?.verbatim ?? false).toBe(false);
    // Text after a message that ends in fixed words still counts against it.
    const g = guide({ errors: [{ message: "The file {name} is too large for upload", meaning: "m", fix: "x" }] });
    expect(guideErrorLead("The file a.pdf is too large for upload and I need it done by five today please", g)?.verbatim ?? false).toBe(false);
  });

  it("a piece needs two meaningful words, or one in three words or the whole short message", () => {
    expect(guideErrorLead("a worker", createShift)).toBeNull();
    expect(guideErrorLead("this worker", createShift)).toBeNull();
    expect(guideErrorLead("already has", createShift)).toBeNull(); // "has" is a stock word (it is never stemmed)
    expect(guideErrorLead("hours overlap", createShift)?.error).toBe(msg(createShift, "The worker already has"));
    expect(guideErrorLead("roster this worker", createShift)?.error).toBe(msg(createShift, "Cannot roster"));
  });
});

describe("fix round 3: a cut-off start must still be the message", () => {
  it("leads only when it starts at the message, runs past its first part, holds three fixed words and is mostly the message", () => {
    const upload = guide({ errors: [{ message: "The file {name} is too large for upload", meaning: "m", fix: "x" }] });
    expect(guideErrorLead("is too large for upload the file", upload)).toBeNull(); // the first part last: nothing after it
    const paid = guide({ errors: [{ message: "Paid on {date}. Check the remittance before you reconcile.", meaning: "p", fix: "x" }] });
    expect(guideErrorLead("paid on monday", paid)).toBeNull(); // two fixed words
    const overlap = guide({ errors: [{ message: "The worker already has {shift} on {date} — the hours overlap", meaning: "o", fix: "x" }] });
    expect(guideErrorLead("my manager told me yesterday afternoon in the office that the worker already has jane", overlap)).toBeNull();
    expect(guideErrorLead("The worker already has Jane Smith", overlap)).toEqual({ error: overlap.errors![0], verbatim: false });
  });

  it("'has' is a stock word: a run of stock words alone is no piece", () => {
    const g = guide({ errors: [{ message: "It has not been done", meaning: "d", fix: "x" }] });
    expect(guideErrorLead("has not been", g)).toBeNull();
    expect(guideErrorLead("not been done", g)?.error).toBe(g.errors![0]);
  });
});
