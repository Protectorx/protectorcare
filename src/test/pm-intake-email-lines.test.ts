import { describe, it, expect } from "vitest";
import { lineIssues, lineNeedsConfirming, normaliseInvoiceLines } from "../../supabase/functions/_shared/invoice-lines";
import { attachmentName, parseSesInbound, pickInvoiceAttachments } from "../../supabase/functions/_shared/ses-inbound";

describe("invoice line normalisation (extract-provider-invoice)", () => {
  it("keeps legible values and nulls the rest — never guesses", () => {
    const lines = normaliseInvoiceLines([
      { description: " Community access ", support_item_number: "04_104_0125_6_1", service_date: "2026-08-12", quantity: 3.03, unit_price: "$67.56" },
      { description: "Travel", support_item_number: "see attached", service_date: "12/08/2026", quantity: "6.4 km", unit_price: 0.99 },
      "junk",
      { support_item_number: "01 011 0107 1 1", service_date: "2026-02-30", quantity: -1, unit_price: null },
    ]);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toEqual({ description: "Community access", support_item_number: "04_104_0125_6_1", service_date: "2026-08-12", quantity: 3.03, unit_price: 67.56 });
    expect(lines[1]).toMatchObject({ support_item_number: null, service_date: null, quantity: 6.4, unit_price: 0.99 });
    expect(lines[2]).toMatchObject({ support_item_number: null, service_date: null, quantity: null, unit_price: null });
    expect(lines.map(lineNeedsConfirming)).toEqual([false, true, true]);
    expect(normaliseInvoiceLines(null)).toEqual([]);
  });

  it("flags unread lines and a mismatch against the invoice before GST", () => {
    const good = normaliseInvoiceLines([
      { support_item_number: "04_104_0125_6_1", service_date: "2026-08-12", quantity: 3, unit_price: 67.56 },
      { support_item_number: "04_590_0125_6_1", service_date: "2026-08-12", quantity: 6.4, unit_price: 0.99 },
    ]);
    expect(lineIssues(good, 209.02, 0)).toEqual([]);
    expect(lineIssues(good, 250, 0)[0]).toMatch(/add up to \$209\.02 but the invoice is \$250\.00/);
    expect(lineIssues([], 10, 0)[0]).toMatch(/No line items/);
    const partial = normaliseInvoiceLines([{ support_item_number: null, service_date: "2026-08-12", quantity: 1, unit_price: 1 }]);
    expect(lineIssues(partial, 1, 0)).toEqual(["Line 1 couldn’t be fully read — confirm it against the document."]);
  });
});

describe("SES inbound notification (pm-invoice-email-inbound)", () => {
  const base = {
    notificationType: "Received",
    mail: { source: "bounce@harbour.example", messageId: "ses-1", destination: ["PM-abc123abc123@invoices.example.test"],
      commonHeaders: { from: ["Harbour Accounts <Accounts@Harbour.example>"], subject: "Invoice INV-2026-118", messageId: "<m1@harbour.example>" } },
    receipt: { recipients: ["pm-abc123abc123@invoices.example.test"], spamVerdict: { status: "PASS" }, virusVerdict: { status: "PASS" },
      action: { type: "S3", bucketName: "pm-inbound", objectKey: "mail/ses-1" } },
  };

  it("reads recipients, sender, subject and the S3 location", () => {
    const n = parseSesInbound(JSON.stringify(base))!;
    expect(n.recipients).toEqual(["pm-abc123abc123@invoices.example.test"]);
    expect(n.sender).toBe("accounts@harbour.example");
    expect(n.subject).toBe("Invoice INV-2026-118");
    expect(n.messageId).toBe("<m1@harbour.example>");
    expect(n.source).toEqual({ kind: "s3", bucket: "pm-inbound", key: "mail/ses-1" });
    expect(n.virusFailed || n.spamFailed).toBe(false);
  });

  it("reads inline content and verdicts; ignores anything that is not a received mail", () => {
    const n = parseSesInbound(JSON.stringify({ ...base, content: "UmF3", receipt: { ...base.receipt, action: { type: "SNS", encoding: "BASE64" }, virusVerdict: { status: "FAIL" } } }))!;
    expect(n.source).toEqual({ kind: "inline", content: "UmF3", encoding: "BASE64" });
    expect(n.virusFailed).toBe(true);
    expect(parseSesInbound(JSON.stringify({ notificationType: "Bounce" }))).toBeNull();
    expect(parseSesInbound("not json")).toBeNull();
  });

  it("treats the sender as verified only when the From domain passed DMARC", () => {
    expect(parseSesInbound(JSON.stringify(base))!.senderVerified).toBe(false);
    for (const status of ["FAIL", "GRAY", "PROCESSING_FAILED"]) {
      expect(parseSesInbound(JSON.stringify({ ...base, receipt: { ...base.receipt, dmarcVerdict: { status } } }))!.senderVerified).toBe(false);
    }
    expect(parseSesInbound(JSON.stringify({ ...base, receipt: { ...base.receipt, dmarcVerdict: { status: "PASS" } } }))!.senderVerified).toBe(true);
  });

  it("files PDFs and photos only, up to five, 15 MB each", () => {
    const atts = [
      { filename: "invoice.pdf", mimeType: "application/pdf", size: 1000 },
      { filename: "logo.gif", mimeType: "image/gif", size: 1000 },
      { filename: "scan.JPG", mimeType: "application/octet-stream", size: 1000 },
      { filename: "huge.pdf", mimeType: "application/pdf", size: 16 * 1024 * 1024 },
      { filename: "empty.pdf", mimeType: "application/pdf", size: 0 },
      ...Array.from({ length: 6 }, (_, i) => ({ filename: `p${i}.png`, mimeType: "image/png", size: 10 })),
    ];
    expect(pickInvoiceAttachments(atts)).toEqual([0, 2, 5, 6, 7]);
    expect(attachmentName({ filename: "../My Invoice (1).pdf", mimeType: "application/pdf", size: 1 }, 0)).toBe("_My_Invoice_1_.pdf");
    expect(attachmentName({ filename: null, mimeType: "image/png", size: 1 }, 2)).toBe("attachment-3.png");
    expect(attachmentName({ filename: "photo.jpeg", mimeType: "image/jpeg", size: 1 }, 0)).toBe("photo.jpeg");
  });
});
