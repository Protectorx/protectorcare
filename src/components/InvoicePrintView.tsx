import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";
import { useStorageUrl } from "@/lib/storage-refs";

interface LineItem {
  service_date?: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  tax_rate: number;
  subtotal: number;
}

interface InvoiceSettings {
  logo_url?: string;
  company_name?: string;
  company_address?: string;
  company_phone?: string;
  company_email?: string;
  tax_label?: string;
  tax_number?: string;
  brand_color?: string;
  template?: string;
  footer_text?: string;
  payment_method?: string;
  bank_name?: string;
  bsb?: string;
  account_number?: string;
  client_abn_label?: string;
}

interface InvoiceData {
  invoice_number: string;
  issued_date: string;
  due_date: string | null;
  status: string;
  subtotal: number;
  tax_amount: number;
  total: number;
  notes: string | null;
  reference?: string | null;
  contact_name: string;
  contact_address?: string | null;
  contact_abn?: string | null;
  tenant_name: string;
  line_items?: LineItem[];
  settings?: InvoiceSettings | null;
}

function buildStyles(color: string) {
  return `
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; padding: 40px; color: #1a1a2e; font-size: 14px; }

    .inv-title { font-size: 28px; font-weight: 300; margin-bottom: 32px; }

    .top-section { display: flex; justify-content: space-between; margin-bottom: 24px; }
    .top-left { max-width: 55%; }
    .top-right { text-align: right; }
    .top-right img { max-height: 80px; max-width: 180px; margin-bottom: 8px; }

    .party-label { font-size: 12px; font-weight: 700; color: #64748b; margin-bottom: 4px; }
    .party-name { font-weight: 600; }
    .party-detail { color: #374151; line-height: 1.6; }

    .company-name { font-weight: 600; }
    .company-detail { color: #374151; line-height: 1.6; font-size: 13px; }

    .summary-row { display: flex; gap: 0; border-top: 1px solid #e5e7eb; border-bottom: 1px solid #e5e7eb; margin: 24px 0; }
    .summary-cell { flex: 1; padding: 12px 16px; border-right: 1px solid #e5e7eb; }
    .summary-cell:last-child { border-right: none; }
    .summary-cell.amount-due { flex: 1.2; }
    .summary-label { font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px; }
    .summary-value { font-size: 14px; font-weight: 600; }
    .summary-value.large { font-size: 22px; font-weight: 700; }
    .summary-value.due-date { font-size: 18px; font-weight: 700; }

    .link { color: ${color}; font-weight: 600; font-size: 13px; margin-bottom: 20px; display: block; }

    table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
    thead { border-bottom: 2px solid #e5e7eb; }
    th { text-align: left; font-size: 12px; color: #64748b; padding: 8px 10px; font-weight: 600; }
    th.text-right { text-align: right; }
    td { padding: 10px; border-bottom: 1px solid #f1f5f9; font-size: 14px; }
    td.text-right { text-align: right; }

    .bottom-section { display: flex; justify-content: space-between; margin-top: 16px; }
    .payment-info { max-width: 50%; font-size: 13px; color: #374151; line-height: 1.7; }
    .payment-info strong { display: block; margin-bottom: 4px; }

    .totals { width: 240px; }
    .totals .row { display: flex; justify-content: space-between; padding: 4px 0; font-size: 14px; }
    .totals .row.grand { border-top: 1px solid #e5e7eb; padding-top: 8px; margin-top: 4px; }
    .totals .row.amount-due { border-top: 2px solid #1a1a2e; padding-top: 10px; margin-top: 6px; font-weight: 700; font-size: 18px; }

    .footer { margin-top: 40px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 16px; }

    @media print { body { padding: 20px; } }
  `;
}

export function InvoicePrintView({ invoice }: { invoice: InvoiceData }) {
  const printRef = useRef<HTMLDivElement>(null);
  const s = invoice.settings;
  // The logo lives in the private `files` bucket: sign it for this render.
  const { data: logoSrc } = useStorageUrl(s?.logo_url);

  const handlePrint = async () => {
    const content = printRef.current;
    if (!content) return;
    // Clone content and convert logo to base64 for cross-origin print window
    const clone = content.cloneNode(true) as HTMLElement;
    const img = clone.querySelector("img[alt='Logo']") as HTMLImageElement | null;
    if (img && img.src) {
      try {
        const resp = await fetch(img.src);
        const blob = await resp.blob();
        const dataUrl = await new Promise<string>((res) => {
          const reader = new FileReader();
          reader.onloadend = () => res(reader.result as string);
          reader.readAsDataURL(blob);
        });
        img.src = dataUrl;
      } catch { /* logo will be skipped if fetch fails */ }
    }
    const w = window.open("", "_blank");
    if (!w) return;
    // Both go into raw HTML in a same-origin window: a hex colour only, and the number escaped.
    const color = /^#[0-9a-f]{3,8}$/i.test(s?.brand_color ?? "") ? s!.brand_color! : "#1a1a2e";
    const title = String(invoice.invoice_number).replace(/[<>&"]/g, "");
    w.document.write(`
      <html><head><title>Invoice ${title}</title>
      <style>${buildStyles(color)}</style></head><body>${clone.innerHTML}</body></html>
    `);
    w.document.close();
    w.print();
  };

  const fmt = (v: number) =>
    new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(v);
  const fmtDate = (d: string) => {
    const date = new Date(d);
    return date.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
  };

  const companyName = s?.company_name || invoice.tenant_name;
  const taxLabel = s?.tax_label || "GST";
  const abnLabel = s?.client_abn_label || "ABN";
  const lineItems = invoice.line_items || [];
  const hasLineItems = lineItems.length > 0;

  return (
    <>
      <Button variant="outline" size="sm" onClick={handlePrint}>
        <Download className="h-4 w-4 mr-1" /> PDF
      </Button>

      <div ref={printRef} style={{ display: "none" }}>
        {/* Title + Logo */}
        <div className="top-section">
          <div>
            <div className="inv-title">Invoice</div>
          </div>
          <div className="top-right">
            {logoSrc && <img src={logoSrc} alt="Logo" />}
          </div>
        </div>

        {/* Bill To + Company */}
        <div className="top-section">
          <div className="top-left">
            <div className="party-label">Bill to</div>
            <div className="party-name">{invoice.contact_name}</div>
            {invoice.contact_address && (
              <div className="party-detail">{invoice.contact_address}</div>
            )}
            {invoice.contact_abn && (
              <div className="party-detail">{abnLabel}:&nbsp;&nbsp;{invoice.contact_abn}</div>
            )}
          </div>
          <div className="top-right">
            <div className="company-name">{companyName}</div>
            {s?.company_address && (
              <div className="company-detail">{s.company_address}</div>
            )}
            {s?.tax_number && (
              <div className="company-detail">{abnLabel}:&nbsp;&nbsp;{s.tax_number}</div>
            )}
          </div>
        </div>

        {/* Summary Row */}
        <div className="summary-row">
          <div className="summary-cell amount-due">
            <div className="summary-label">Amount due</div>
            <div className="summary-value large">{fmt(invoice.total)}</div>
          </div>
          <div className="summary-cell">
            <div className="summary-label">Due date</div>
            <div className="summary-value due-date">{invoice.due_date ? fmtDate(invoice.due_date) : "—"}</div>
          </div>
          <div className="summary-cell">
            <div className="summary-label">Issue date</div>
            <div className="summary-value">{fmtDate(invoice.issued_date)}</div>
          </div>
          <div className="summary-cell">
            <div className="summary-label">Invoice number</div>
            <div className="summary-value">{invoice.invoice_number}</div>
          </div>
          <div className="summary-cell">
            <div className="summary-label">Reference</div>
            <div className="summary-value">{invoice.reference || "—"}</div>
          </div>
        </div>

        {/* Line items table */}
        <table>
          <thead>
            <tr>
              <th>Service Date</th>
              <th>Description</th>
              <th className="text-right">Quantity</th>
              <th className="text-right">Price</th>
              <th className="text-right">{taxLabel}</th>
              <th className="text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {hasLineItems ? (
              lineItems.map((li, i) => (
                <tr key={i}>
                  <td>{li.service_date ? fmtDate(li.service_date) : "—"}</td>
                  <td>{li.description}</td>
                  <td className="text-right">{li.quantity}</td>
                  <td className="text-right">{li.unit_price.toFixed(2)}</td>
                  <td className="text-right">{li.tax_rate}%</td>
                  <td className="text-right">{li.subtotal.toFixed(2)}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td>—</td>
                <td>{invoice.notes || "Services rendered"}</td>
                <td className="text-right">1</td>
                <td className="text-right">{invoice.subtotal.toFixed(2)}</td>
                <td className="text-right">0%</td>
                <td className="text-right">{invoice.subtotal.toFixed(2)}</td>
              </tr>
            )}
          </tbody>
        </table>

        {/* Bottom: Payment info left, Totals right */}
        <div className="bottom-section">
          <div className="payment-info">
            {(s?.payment_method || s?.bank_name || s?.bsb || s?.account_number) && (
              <>
                {s?.payment_method && <div>Payment preferred - {s.payment_method}</div>}
                {s?.bank_name && <div>{s.bank_name}</div>}
                {s?.bsb && <div>BSB: {s.bsb}</div>}
                {s?.account_number && <div>AccNo: {s.account_number}</div>}
              </>
            )}
          </div>
          <div className="totals">
            <div className="row"><span>Subtotal</span><span>{invoice.subtotal.toFixed(2)}</span></div>
            <div className="row"><span>Total {taxLabel}</span><span>{invoice.tax_amount.toFixed(2)}</span></div>
            <div className="row grand"><span>Total</span><span>{invoice.total.toFixed(2)}</span></div>
            <div className="row amount-due"><span>Amount due</span><span>{fmt(invoice.total)}</span></div>
          </div>
        </div>

        {s?.footer_text && <div className="footer">{s.footer_text}</div>}
      </div>
    </>
  );
}
