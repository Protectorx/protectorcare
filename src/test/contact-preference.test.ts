// @vitest-environment node
// P04: the contact-channel rule the screens show must be the database's (public.contact_channel_allowed in
// 20261223140200), which send-sms and the email service enforce; and the email reply for a withheld message is
// reported as not sent.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contactChannelAllowed, preferenceLabel, preferenceWarning, criticalAlerts, type ClientAlertItem } from "@/lib/contact-preference";
import { classifySendReply } from "@/lib/communication-service";

const MIGRATION = readFileSync(join(process.cwd(), "supabase/migrations/20261223140200_client_alerts_and_contact_preference.sql"), "utf8");

describe("contact preference rule", () => {
  it("matches the matrix the SQL suite pins (P1)", () => {
    const cases: [string | null, "phone" | "sms" | "email", boolean][] = [
      [null, "sms", true], ["sms", "sms", true], ["sms", "email", false], ["email", "sms", false], ["email", "email", true],
      ["written", "email", true], ["written", "sms", false], ["written", "phone", false], ["phone", "phone", true],
      ["phone", "sms", false], ["phone", "email", false],
    ];
    for (const [pref, ch, want] of cases) expect([pref, ch, contactChannelAllowed(pref, ch)]).toEqual([pref, ch, want]);
  });

  it("is the same expression as the database function", () => {
    const body = MIGRATION.match(/function public\.contact_channel_allowed[\s\S]*?\$\$([\s\S]*?)\$\$/)?.[1] ?? "";
    expect(body.replace(/\s+/g, " ").trim()).toBe(
      "select _preference is null or _preference = _channel or (_preference = 'written' and _channel = 'email');",
    );
  });

  it("treats an unknown stored value as no preference", () => {
    expect(contactChannelAllowed("fax", "sms")).toBe(true);
    expect(preferenceLabel("fax")).toBeNull();
  });

  it("warns staff in plain words, and says nothing when the channel is the preferred one", () => {
    expect(preferenceWarning("written", "phone", "Alex Rivers")).toBe(
      "Alex Rivers asked to be contacted in writing only (email or post), with no phone calls or texts. Don't send a phone call.",
    );
    expect(preferenceWarning("sms", "email", null)).toBe("This client asked to be contacted by text message. Don't send an email.");
    expect(preferenceWarning("written", "email", "Alex")).toBeNull();
    expect(preferenceWarning(null, "sms", "Alex")).toBeNull();
  });

  it("picks out the critical alerts", () => {
    const a = (level: ClientAlertItem["level"]): ClientAlertItem => ({ kind: "alert", level, label: "Risk", title: level, detail: null });
    expect(criticalAlerts([a("info"), a("critical"), a("warning")]).map((x) => x.title)).toEqual(["critical"]);
    expect(criticalAlerts(undefined)).toEqual([]);
  });
});

describe("an email withheld by the client's preference", () => {
  it("is reported as not sent, naming the preference", () => {
    expect(classifySendReply({ success: false, queued: false, reason: "contact_preference", preference: "sms" } as never, null)).toEqual({
      outcome: "failed",
      message: "Not sent: this client asked to be contacted by text message, not by email.",
    });
  });
});
