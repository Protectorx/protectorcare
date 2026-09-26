import { describe, it, expect } from "vitest";
import {
  classifyOptKeyword, computeTwilioSignature, normalizeAuPhone, verifyTwilioSignature,
} from "../../supabase/functions/_shared/twilio";

describe("Twilio request signature (twilio-sms-webhook)", () => {
  // Twilio's documented example: token 12345, this URL and these params sign to 0/KCTR6DLpKmkAf8muzZqo1nDgQ=.
  const url = "https://mycompany.com/myapp.php?foo=1&bar=2";
  const params: Array<[string, string]> = [
    ["Digits", "1234"], ["To", "+18005551212"], ["From", "+12349013030"],
    ["Caller", "+12349013030"], ["CallSid", "CA1234567890ABCDE"],
  ];

  it("matches Twilio's published example", async () => {
    expect(await computeTwilioSignature("12345", url, params)).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
  });

  it("verifies the real signature and rejects forgeries", async () => {
    expect(await verifyTwilioSignature("12345", url, params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(true);
    expect(await verifyTwilioSignature("wrong-token", url, params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(false);
    expect(await verifyTwilioSignature("12345", url + "&x=1", params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(false);
    expect(await verifyTwilioSignature("12345", url, [...params, ["MessageStatus", "delivered"]], "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(false);
    expect(await verifyTwilioSignature("12345", url, params, null)).toBe(false);
  });
});

describe("SMS opt-out keywords and numbers", () => {
  it("recognises STOP-family and START-family replies only as whole messages", () => {
    expect(classifyOptKeyword("STOP")).toBe("opt_out");
    expect(classifyOptKeyword(" stop ")).toBe("opt_out");
    expect(classifyOptKeyword("Unsubscribe.")).toBe("opt_out");
    expect(classifyOptKeyword("START")).toBe("opt_in");
    expect(classifyOptKeyword("please stop by at 3")).toBeNull();
    expect(classifyOptKeyword("thanks")).toBeNull();
  });

  it("normalises Australian numbers to E.164 (matches public.normalize_au_phone)", () => {
    expect(normalizeAuPhone("0412 345 678")).toBe("+61412345678");
    expect(normalizeAuPhone("61412345678")).toBe("+61412345678");
    expect(normalizeAuPhone("+61 412-345-678")).toBe("+61412345678");
    expect(normalizeAuPhone("(02) 9876 5432")).toBe("+61298765432");
    expect(normalizeAuPhone("")).toBe("");
  });
});
