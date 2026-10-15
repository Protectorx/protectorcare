import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dnsRecordsFor, relativeRecordName, type DnsRecord } from "@/lib/email-domain";

function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  };
  return (
    <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={copy} aria-label={`Copy ${label}`}>
      {state === "copied" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      <span className="sr-only">{state === "failed" ? "Copy failed — select the text and copy it" : `Copy ${label}`}</span>
      {state === "failed" && <span className="ml-1 text-xs text-destructive">Copy failed</span>}
    </Button>
  );
}

const PURPOSE_LABEL: Record<DnsRecord["purpose"], string> = {
  dkim: "DKIM",
  mail_from_mx: "MAIL FROM",
  mail_from_spf: "SPF",
  dmarc: "DMARC",
};

/**
 * The exact records to publish. Shows the fully-qualified name and the short "host" form most DNS
 * providers ask for. With no DKIM tokens yet, says so rather than showing placeholder records.
 */
export default function DnsRecordsTable(props: {
  domain: string; mailFromDomain: string; dkimTokens: string[]; region: string;
  dkimStatus?: string; mailFromStatus?: string;
}) {
  if (props.dkimTokens.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Amazon SES has not returned the DKIM records for this domain yet. Use “Check status” to fetch them.
      </p>
    );
  }
  const records = dnsRecordsFor(props);
  const statusFor = (r: DnsRecord) =>
    r.purpose === "dkim" ? props.dkimStatus : r.purpose === "dmarc" ? undefined : props.mailFromStatus;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-24">Type</TableHead>
            <TableHead>Name / host</TableHead>
            <TableHead>Value</TableHead>
            <TableHead className="w-28">Purpose</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {records.map((r) => {
            const value = r.priority != null ? `${r.priority} ${r.value}` : r.value;
            const st = statusFor(r);
            return (
              <TableRow key={`${r.type}-${r.name}-${r.value}`} data-testid={`dns-${r.purpose}`}>
                <TableCell className="font-mono text-xs">
                  {r.type}
                  {r.priority != null && <div className="text-muted-foreground">priority {r.priority}</div>}
                </TableCell>
                <TableCell className="font-mono text-xs break-all">
                  <div className="flex items-start gap-1">
                    <span>{r.name}</span>
                    <CopyButton value={r.name} label={`${PURPOSE_LABEL[r.purpose]} name`} />
                  </div>
                  <div className="text-muted-foreground">host: {relativeRecordName(r.name, props.domain)}</div>
                </TableCell>
                <TableCell className="font-mono text-xs break-all">
                  <div className="flex items-start gap-1">
                    <span>{value}</span>
                    <CopyButton value={r.priority != null ? r.value : value} label={`${PURPOSE_LABEL[r.purpose]} value`} />
                  </div>
                </TableCell>
                <TableCell className="text-xs">
                  <div className="flex flex-wrap items-center gap-1">
                    <span>{PURPOSE_LABEL[r.purpose]}</span>
                    {!r.required && <Badge variant="outline">recommended</Badge>}
                    {st && <Badge variant={st === "SUCCESS" ? "default" : st === "FAILED" ? "destructive" : "secondary"}>{st.toLowerCase().replace("_", " ")}</Badge>}
                  </div>
                  <p className="mt-1 text-muted-foreground">{r.note}</p>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
