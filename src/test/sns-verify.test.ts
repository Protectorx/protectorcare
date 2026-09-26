import { describe, it, expect } from "vitest";
import {
  isValidSnsCertUrl, isValidSnsSubscribeUrl, parseSesFeedback, snsStringToSign, spkiFromCertificate, pemToDer,
  verifySnsSignature, type SnsMessage,
} from "../../supabase/functions/_shared/sns";

// Fixture: a throwaway self-signed RSA certificate and signatures made with its key by openssl
// (`openssl dgst -sha256|-sha1 -sign`) over the canonical SNS string for MESSAGE below.
const CERT = `-----BEGIN CERTIFICATE-----
MIIDBzCCAe+gAwIBAgIUZp4hM2UEZbj+TyzNoX4igp4l8vkwDQYJKoZIhvcNAQEL
BQAwEzERMA8GA1UEAwwIc25zLnRlc3QwHhcNMjYwOTI2MDYyODQwWhcNMzYwOTIz
MDYyODQwWjATMREwDwYDVQQDDAhzbnMudGVzdDCCASIwDQYJKoZIhvcNAQEBBQAD
ggEPADCCAQoCggEBALFpMDK5I7VZyioyn+eCyxOp8a272MYxnrRS18wdNX36huzo
wLjAcj56+av8MUptBsaXCq9bwogwnOMnovQw3uqWqL3GatLNJdlAY37A9ZcYbOB2
hnsl2agx/dJ6SgC1mmN9qNrkgmTZPGrLfD8jM0IEd2h967HQEgLCyyaS8BW1ZTok
DS2jaDu1Nqn8H5sTA1wJA75/MBQvIumZgGbIOVXLINXgnh1aPLOloLIWp1qmF+JV
RDJxpLBfElF/cOmwAEjfGhWD1r0VSRDfwTf/4k63CTBtYFDxTw8HVDelR5HhOg95
cnGXrTpzN+22cjcr2xMRAfPsYEqcDdk7qLHauekCAwEAAaNTMFEwHQYDVR0OBBYE
FGvO0ACLyb0AOZvSvhJXfggHDixpMB8GA1UdIwQYMBaAFGvO0ACLyb0AOZvSvhJX
fggHDixpMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAAb0eHvA
qfRn2ZfalU8o9u9Gh4j9kyIDXL0P5YISAaup1+gCJLLL2d62pxY1jKEoedZxsYQ+
UnAu2j0LWPbmehpNahrv1BqVlQE0cbXPDQdhZMSQAwI7df3Lo80n8OxeSEGnVNt8
22Ys4sQhWhapQfi4gSA8T2COBpX+frrkHLoFU+pUHo0zPxtoIz5yXfTfmppSqblv
dpw2BaIn6UvXePdnCqHWEjkCFnfxpH0e9QFTaLyz+sfqC/zusrrieHvTJIqZmTWN
krr6Nu2hBmxhJZQgI6czOCTLmpgD6l/qZhJDACpmPq3qes+XFuBKCHbbPi8V3R/5
/N9jHmFrbGhww6U=
-----END CERTIFICATE-----`;
const SIG_SHA256 = "a89LQ9/gINBl64i1Y8h9oy3WSzZtMvIP4r1BK4pQeyekc+U0wQz9lCQFRP2F0IMQAjtXWHcsk9Z4siF5et9MMMB+MGrOrc2HvUNApQeXC4CgzREJKxc1QufKDuQW+LAfzs0gGO8c2C7Jh9CZ59xmuqb+z43VEQBdnCBDuhuRX8YgCl/FGGNzH6iM854Cg1Z/YdJjU9VgACjMbL2gs3B8nPSVnSYhEqB1ebhzQfpptCqyx9gxjx1vRmye02W+zmRqvle5OQh83nOZzXwPMOJaYRmFGXhhylbOu5s1TGbRG9LPREdyvfngkfF9m3A1+vZwsqx4GtR/f0B//62doNSfdA==";
const SIG_SHA1 = "R/vyzngqJl5nnmOylibbYoIMjgrpgtbHWOxRQzMd9LqObpYlOWJDXM+t8W2t68HcyBvYgP0TKqU1KU38D/GFPrTFMEejdD+ldsBCBvIJakNTZ6zDLoDINTr2NtK7SkguVyC2AcJVtHd8vMrwqQLr3IdYovpjGyak9gzFtH6JaOWS1o9RZF0N2Q4qkU3OQ2KqrkB0SOOQLZH3lxWsAfJ6tSY0pBOpsoV5jOzvlgXY6ANmzmxLUhvOMUymOGfvFn9+fe/4aVeDHyHwBDuxu1zQHDT6z4xEKCYyX6D8WhISEtiSCNb4dyJ2Hh7MJ8Aj5m1Z9HFlxxzMt83xZD68zt/lIA==";

const MESSAGE: SnsMessage = {
  Type: "Notification",
  MessageId: "msg-1",
  TopicArn: "arn:aws:sns:ap-southeast-2:123:ses",
  Message: '{"notificationType":"Bounce","bounce":{"bounceType":"Permanent","bouncedRecipients":[{"emailAddress":"Gone@Example.com"}]},"mail":{"messageId":"ses-1"}}',
  Timestamp: "2026-09-26T00:00:00.000Z",
  SignatureVersion: "2",
  Signature: SIG_SHA256,
  SigningCertURL: "https://sns.ap-southeast-2.amazonaws.com/SimpleNotificationService-abc.pem",
};

describe("SNS verification (ses-sns-events)", () => {
  it("builds the canonical notification string (Subject omitted when absent)", () => {
    expect(snsStringToSign(MESSAGE)).toBe(
      `Message\n${MESSAGE.Message}\nMessageId\nmsg-1\nTimestamp\n2026-09-26T00:00:00.000Z\n` +
      `TopicArn\narn:aws:sns:ap-southeast-2:123:ses\nType\nNotification\n`,
    );
  });

  it("extracts an importable public key from the certificate", async () => {
    const spki = spkiFromCertificate(pemToDer(CERT));
    await expect(
      crypto.subtle.importKey("spki", spki, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]),
    ).resolves.toBeTruthy();
  });

  it("accepts a genuine signature (v2 SHA-256 and v1 SHA-1)", async () => {
    expect(await verifySnsSignature(MESSAGE, CERT)).toBe(true);
    expect(await verifySnsSignature({ ...MESSAGE, SignatureVersion: "1", Signature: SIG_SHA1 }, CERT)).toBe(true);
  });

  it("rejects a tampered message, a wrong version and an unknown type", async () => {
    expect(await verifySnsSignature({ ...MESSAGE, Message: MESSAGE.Message.replace("Gone", "Other") }, CERT)).toBe(false);
    expect(await verifySnsSignature({ ...MESSAGE, TopicArn: "arn:aws:sns:ap-southeast-2:123:other" }, CERT)).toBe(false);
    expect(await verifySnsSignature({ ...MESSAGE, SignatureVersion: "3" }, CERT)).toBe(false);
    expect(await verifySnsSignature({ ...MESSAGE, Type: "Bogus" }, CERT)).toBe(false);
  });

  it("only trusts certificate / subscribe URLs on sns.<region>.amazonaws.com over https", () => {
    expect(isValidSnsCertUrl(MESSAGE.SigningCertURL)).toBe(true);
    expect(isValidSnsCertUrl("http://sns.ap-southeast-2.amazonaws.com/x.pem")).toBe(false);
    expect(isValidSnsCertUrl("https://sns.ap-southeast-2.amazonaws.com.evil.tld/x.pem")).toBe(false);
    expect(isValidSnsCertUrl("https://evil.tld/sns.ap-southeast-2.amazonaws.com/x.pem")).toBe(false);
    expect(isValidSnsCertUrl("https://sns.ap-southeast-2.amazonaws.com/x.txt")).toBe(false);
    expect(isValidSnsSubscribeUrl("https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription")).toBe(true);
    expect(isValidSnsSubscribeUrl("https://169.254.169.254/latest")).toBe(false);
  });

  it("suppresses permanent bounces and complaints only", () => {
    const b = parseSesFeedback(MESSAGE.Message);
    expect(b.kind).toBe("bounce");
    expect(b.suppress).toEqual(["gone@example.com"]);
    expect(b.sesMessageId).toBe("ses-1");

    const transient = parseSesFeedback(JSON.stringify({
      notificationType: "Bounce", bounce: { bounceType: "Transient", bouncedRecipients: [{ emailAddress: "a@b.co" }] },
    }));
    expect(transient.suppress).toEqual([]);

    const complaint = parseSesFeedback(JSON.stringify({
      eventType: "Complaint", complaint: { complainedRecipients: [{ emailAddress: "X@Y.co" }, { emailAddress: "x@y.co" }] },
    }));
    expect(complaint.kind).toBe("complaint");
    expect(complaint.suppress).toEqual(["x@y.co"]);

    expect(parseSesFeedback(JSON.stringify({ notificationType: "Delivery" })).kind).toBe("other");
    expect(parseSesFeedback("not json").kind).toBe("other");
  });
});
