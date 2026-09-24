import { describe, it, expect } from "vitest";
import {
  isNoteTooVague,
  distinctWordCount,
  MIN_NOTE_CHARS,
  MIN_DISTINCT_WORDS,
} from "@/lib/shift-note-validation";

// The note the AI Suggest button produces — fluent, specific, ~60 words. The OLD
// unanchored regex rejected it for containing "good", "fine" and "none" inside real
// sentences, which is exactly the false positive this module exists to kill.
const AI_NOTE =
  "Supported Margaret with her morning personal care routine as set out in her care plan. " +
  "She was in good spirits on arrival and engaged willingly with showering and dressing, " +
  "requiring standby assistance only. Fine motor tasks such as buttoning were completed " +
  "independently. Breakfast was prepared and eaten in full. None of the planned tasks were " +
  "refused, and no pain or discomfort was reported at any point during the shift.";

describe("isNoteTooVague", () => {
  it("passes a fluent, specific AI-generated note", () => {
    const result = isNoteTooVague(AI_NOTE);
    expect(result.vague).toBe(false);
    expect(result.reason).toBeUndefined();
  });

  it("passes a shorter but substantive human note", () => {
    const result = isNoteTooVague(
      "Assisted James with meal preparation and he ate the whole serving without prompting.",
    );
    expect(result.vague).toBe(false);
  });

  it("rejects the stock phrase 'all good'", () => {
    const result = isNoteTooVague("all good");
    expect(result.vague).toBe(true);
    expect(result.reason).toBeTruthy();
  });

  it("rejects 'Good' on its own", () => {
    expect(isNoteTooVague("Good").vague).toBe(true);
    expect(isNoteTooVague("Good.").vague).toBe(true);
    expect(isNoteTooVague("  GOOD  ").vague).toBe(true);
  });

  it.each([
    "Nothing to report",
    "nothing to report.",
    "No issues",
    "N/A",
    "nil",
    "ok",
    "Okay!",
    "Went well",
    "uneventful",
  ])("rejects stock phrase %j", (phrase) => {
    expect(isNoteTooVague(phrase).vague).toBe(true);
  });

  it("rejects an empty or whitespace-only note", () => {
    expect(isNoteTooVague("").vague).toBe(true);
    expect(isNoteTooVague("   \n ").vague).toBe(true);
    expect(isNoteTooVague(null).vague).toBe(true);
    expect(isNoteTooVague(undefined).vague).toBe(true);
  });

  it("rejects a note shorter than the character minimum", () => {
    const short = "Helped with the shower this morning.";
    expect(short.length).toBeLessThan(MIN_NOTE_CHARS);
    const result = isNoteTooVague(short);
    expect(result.vague).toBe(true);
    expect(result.reason).toContain(String(MIN_NOTE_CHARS));
  });

  it("rejects a long note that recycles too few distinct words", () => {
    // Long enough to clear the character floor, but says nothing.
    const padded = "good good good good good good good good good good good";
    expect(padded.length).toBeGreaterThanOrEqual(MIN_NOTE_CHARS);
    const result = isNoteTooVague(padded);
    expect(result.vague).toBe(true);
    expect(result.reason).toContain("distinct");
  });

  it("does NOT reject a real sentence merely because it contains a stock word", () => {
    for (const note of [
      "Client was in good spirits throughout the community access outing to the library.",
      "Fine motor exercises were completed with the occupational therapy handout provided.",
      "None of the scheduled cleaning tasks were declined; the kitchen and bathroom are done.",
      "Client said she felt okay after lunch and rested in the lounge for twenty minutes.",
    ]) {
      expect(isNoteTooVague(note).vague, note).toBe(false);
    }
  });

  it("is not fooled by two stock phrases stacked together", () => {
    // 'All good. Nothing to report.' is not an exact stock phrase, but it is short and
    // word-poor, so the length/distinct-word rules still catch it.
    expect(isNoteTooVague("All good. Nothing to report.").vague).toBe(true);
  });
});

describe("distinctWordCount", () => {
  it("counts case-insensitively and ignores punctuation", () => {
    expect(distinctWordCount("Good good GOOD.")).toBe(1);
    expect(distinctWordCount("Assisted with the shower; assisted with dressing.")).toBe(5);
  });

  it("returns 0 for an empty string", () => {
    expect(distinctWordCount("")).toBe(0);
  });

  it("agrees with the exported minimum", () => {
    expect(MIN_DISTINCT_WORDS).toBeGreaterThan(0);
  });
});
