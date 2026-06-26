import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

/**
 * Defang CSV cells against the "CSV injection" / "formula injection"
 * class of attack: when a cell starts with `=`, `+`, `-`, `@`, TAB, or
 * CR, Excel/Google Sheets/Numbers treat the value as a formula on
 * import. A malicious row could exfiltrate data via WEBSERVICE() or
 * launch a process via DDE. NDIA's public CSV is unlikely to contain
 * such cells, but we cannot enforce that — and downstream operators
 * routinely re-export this data to spreadsheets for their CFO.
 *
 * The fix is OWASP-recommended: prefix every offending cell with a
 * single quote on ingest. The quote isn't displayed by Excel but
 * disables formula evaluation.
 */
function defangCsvCell(raw: string): string {
  if (!raw) return raw;
  // Common formula triggers + Tab + CR (Excel treats CR-prefixed cells
  // as formula too in some locales).
  if (/^[=+\-@\t\r]/.test(raw)) return "'" + raw;
  return raw;
}

function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { current += ch; }
    } else {
      if (ch === '"') { inQuotes = true; }
      else if (ch === ",") { result.push(defangCsvCell(current.trim())); current = ""; }
      else { current += ch; }
    }
  }
  result.push(defangCsvCell(current.trim()));
  return result;
}

function parsePrice(val: string): number {
  const cleaned = val.replace(/[$,\s]/g, "");
  const n = parseFloat(cleaned);
  return isNaN(n) ? 0 : n;
}

serveWithSentry("fetch-ndis-price-guide", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);

    const anonClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!);
    const { data: { user }, error: authError } = await anonClient.auth.getUser(authHeader.replace("Bearer ", ""));
    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: profile } = await supabase.from("profiles").select("tenant_id").eq("id", user.id).single();
    if (!profile?.tenant_id) {
      return new Response(JSON.stringify({ error: "No tenant found" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json().catch(() => ({}));

    if (!body.csv_data) {
      // No CSV provided — return instructions for manual upload
      return new Response(JSON.stringify({
        error: "The NDIA does not provide a public API. Please download the NDIS Support Catalogue CSV from ndis.gov.au/providers/pricing-arrangements and use the 'Upload CSV' button to import it.",
        fallback: true,
        download_url: "https://www.ndis.gov.au/providers/pricing-arrangements",
      }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const csvText = body.csv_data;

    // Size caps. NDIA's full guide is ~3 MB, ~5 000 rows. Anything
    // wildly bigger is either a misconfigured upload or an attempt to
    // pin the function's memory.
    const MAX_CSV_BYTES = 5 * 1024 * 1024;
    const MAX_CSV_ROWS = 50_000;
    if (typeof csvText !== "string" || csvText.length === 0) {
      return new Response(JSON.stringify({ error: "Invalid csv_data" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (csvText.length > MAX_CSV_BYTES) {
      return new Response(JSON.stringify({ error: "csv_too_large", max_bytes: MAX_CSV_BYTES }), {
        status: 413, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Parse CSV
    const lines = csvText.split(/\r?\n/).filter((l: string) => l.trim());
    if (lines.length > MAX_CSV_ROWS) {
      return new Response(JSON.stringify({ error: "csv_too_many_rows", max_rows: MAX_CSV_ROWS }), {
        status: 413, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (lines.length < 2) {
      return new Response(JSON.stringify({ error: "CSV file appears empty or invalid" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const headers = parseCSVLine(lines[0]).map((h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "_"));

    const colMap = {
      item_number: headers.findIndex((h: string) => h.includes("support_item_number") || (h.includes("item_number") && !h.includes("name")) || h.includes("support_item_ref")),
      item_name: headers.findIndex((h: string) => h.includes("support_item_name") || h.includes("support_category_name") || (h.includes("item_name") && !h.includes("number"))),
      reg_group: headers.findIndex((h: string) => h.includes("registration_group_name") || h.includes("reg_group") || (h.includes("registration_group") && !h.includes("number"))),
      unit: headers.findIndex((h: string) => h === "unit" || h.includes("unit_of_measure")),
      price_national: headers.findIndex((h: string) =>
        (h.includes("national") && (h.includes("price") || h.includes("limit"))) ||
        h === "act" || h === "nsw" || h === "act_nsw" ||
        (h.includes("act_nsw") && !h.includes("remote"))
      ),
      price_remote: headers.findIndex((h: string) =>
        (h.includes("remote") && !h.includes("very") && (h.includes("price") || h.includes("limit"))) ||
        h === "remote"
      ),
      price_very_remote: headers.findIndex((h: string) =>
        (h.includes("very_remote") && (h.includes("price") || h.includes("limit"))) ||
        h === "very_remote"
      ),
    };

    // Fallback: try generic price columns
    if (colMap.price_national === -1) {
      const priceIndices = headers
        .map((h: string, i: number) => (h.includes("price") || h.includes("limit") || h === "act" || h === "nsw") ? i : -1)
        .filter((i: number) => i !== -1);
      if (priceIndices.length >= 1) colMap.price_national = priceIndices[0];
      if (priceIndices.length >= 2) colMap.price_remote = priceIndices[1];
      if (priceIndices.length >= 3) colMap.price_very_remote = priceIndices[2];
    }

    if (colMap.item_number === -1 || colMap.item_name === -1) {
      return new Response(JSON.stringify({
        error: "Could not identify required columns (Support Item Number, Support Item Name) in the CSV. Found headers: " + headers.join(", "),
        headers_found: headers,
        mapped: colMap,
      }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Guard: item_number and item_name must be different columns
    if (colMap.item_number === colMap.item_name) {
      colMap.item_name = headers.findIndex((h: string, i: number) => i !== colMap.item_number && (h.includes("name") || h.includes("description") || h.includes("category_name")));
    }

    console.log("Column mapping:", JSON.stringify(colMap), "Headers:", headers.join(", "));

    const rows: any[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCSVLine(lines[i]);
      const itemNumber = cols[colMap.item_number]?.trim();
      const itemName = cols[colMap.item_name]?.trim();
      if (!itemNumber || !itemName) continue;

      rows.push({
        tenant_id: profile.tenant_id,
        support_item_number: itemNumber,
        support_item_name: itemName,
        registration_group: colMap.reg_group !== -1 ? cols[colMap.reg_group]?.trim() || null : null,
        unit: colMap.unit !== -1 ? cols[colMap.unit]?.trim() || "Hour" : "Hour",
        price_national: colMap.price_national !== -1 ? parsePrice(cols[colMap.price_national] || "0") : 0,
        price_remote: colMap.price_remote !== -1 ? parsePrice(cols[colMap.price_remote] || "0") : 0,
        price_very_remote: colMap.price_very_remote !== -1 ? parsePrice(cols[colMap.price_very_remote] || "0") : 0,
      });
    }

    if (rows.length === 0) {
      return new Response(JSON.stringify({ error: "No valid rows found in the CSV" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Deduplicate rows by support_item_number (last occurrence wins)
    const deduped = new Map<string, any>();
    for (const row of rows) {
      deduped.set(row.support_item_number, row);
    }
    const uniqueRows = Array.from(deduped.values());

    // Upsert in batches of 500
    let inserted = 0;
    const batchSize = 500;
    for (let i = 0; i < uniqueRows.length; i += batchSize) {
      const batch = uniqueRows.slice(i, i + batchSize);
      const { error } = await supabase
        .from("ndis_price_guide")
        .upsert(batch, { onConflict: "tenant_id,support_item_number", ignoreDuplicates: false });
      if (error) {
        console.error("Upsert error:", error);
        return new Response(JSON.stringify({ error: `Database error: ${error.message}`, imported_so_far: inserted }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      inserted += batch.length;
    }

    return new Response(JSON.stringify({
      success: true,
      total_items: rows.length,
      message: `Successfully imported ${rows.length} NDIS price guide items`,
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
