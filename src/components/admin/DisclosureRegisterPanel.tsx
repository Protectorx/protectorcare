import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, AlertTriangle, FileSignature, Search, Download } from "lucide-react";
import { format, parseISO } from "date-fns";

/**
 * The conflict-of-interest disclosure register.
 *
 * Rows are written whenever a participant selects a provider Protector & Care is related to (and by
 * record_conflict_disclosure for ad-hoc disclosures), but nothing displayed them — an acknowledgement
 * trail you can write and not read is a table, not evidence. This is the document an NDIS auditor is
 * actually shown, so it reads as names and dates rather than identifiers.
 *
 * "Shown, not acknowledged" is called out explicitly: a disclosure presented but never confirmed is
 * the weak entry in the register, and it's the one an auditor will pick on.
 */

type Row = {
  disclosure_id: string;
  participant_id: string;
  participant_name: string | null;
  disclosure_type: string | null;
  provider_id: string | null;
  provider_name: string | null;
  provider_affiliated: boolean | null;
  context_ref: string | null;
  disclosure_text: string | null;
  shown_at: string | null;
  acknowledged_at: string | null;
  acknowledged_via: string | null;
  created_by_name: string | null;
};

const TYPE_LABEL: Record<string, string> = {
  affiliated_provider_selected: "Related provider chosen",
  provider_recommendation: "Provider recommendation",
  service_agreement: "Service agreement",
};

const VIA_LABEL: Record<string, string> = {
  participant_portal: "Participant, in their portal",
  recorded_by_coordinator: "Recorded by coordinator",
};

const csvCell = (v: string | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export default function DisclosureRegisterPanel() {
  const [q, setQ] = useState("");

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["conflict_disclosure_register"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Row[]>("get_conflict_disclosure_register");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((r) =>
      [r.participant_name, r.provider_name, r.disclosure_type].some((v) =>
        (v ?? "").toLowerCase().includes(needle),
      ),
    );
  }, [rows, q]);

  const unacknowledged = rows.filter((r) => !r.acknowledged_at).length;

  const exportCsv = () => {
    const header = [
      "Shown", "Acknowledged", "Participant", "Disclosure", "Provider",
      "Related", "Acknowledged via", "Recorded by", "Text",
    ];
    const body = visible.map((r) =>
      [
        r.shown_at ? format(parseISO(r.shown_at), "yyyy-MM-dd HH:mm") : "",
        r.acknowledged_at ? format(parseISO(r.acknowledged_at), "yyyy-MM-dd HH:mm") : "",
        r.participant_name,
        TYPE_LABEL[r.disclosure_type ?? ""] ?? r.disclosure_type,
        r.provider_name,
        r.provider_affiliated == null ? "" : r.provider_affiliated ? "yes" : "no",
        VIA_LABEL[r.acknowledged_via ?? ""] ?? r.acknowledged_via,
        r.created_by_name,
        r.disclosure_text,
      ].map(csvCell).join(","),
    );
    const blob = new Blob([[header.map(csvCell).join(","), ...body].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `conflict-disclosure-register-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Couldn't load the disclosure register: {(error as Error).message}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <FileSignature className="h-4 w-4" /> Disclosure register
              {unacknowledged > 0 && (
                <Badge variant="outline" className="border-destructive bg-destructive/15 text-destructive">
                  {unacknowledged} not acknowledged
                </Badge>
              )}
            </CardTitle>
            <CardDescription>
              Every time a participant was told a provider is related to Protector &amp; Care, and
              what they did next.
            </CardDescription>
          </div>
          {rows.length > 0 && (
            <Button variant="outline" size="sm" onClick={exportCsv}>
              <Download className="h-3.5 w-3.5 mr-1" /> Export CSV
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            No disclosures recorded yet. One is written automatically whenever a participant chooses
            a provider related to Protector &amp; Care.
          </p>
        ) : (
          <>
            <div className="px-4 pb-3">
              <div className="relative max-w-xs">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search participant or provider…"
                  className="pl-8 h-9"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Shown</TableHead>
                    <TableHead>Participant</TableHead>
                    <TableHead>Disclosure</TableHead>
                    <TableHead>Provider</TableHead>
                    <TableHead>Acknowledged</TableHead>
                    <TableHead>Recorded by</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-8">
                        No disclosures match that search.
                      </TableCell>
                    </TableRow>
                  ) : (
                    visible.map((r) => (
                      <TableRow key={r.disclosure_id}>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          {r.shown_at ? format(parseISO(r.shown_at), "dd MMM yy") : "—"}
                        </TableCell>
                        <TableCell className="text-sm">{r.participant_name || "Participant"}</TableCell>
                        <TableCell className="text-xs">
                          {TYPE_LABEL[r.disclosure_type ?? ""] ?? r.disclosure_type ?? "—"}
                          {r.disclosure_text && (
                            <span className="block text-[11px] text-muted-foreground max-w-[280px]">
                              {r.disclosure_text}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">
                          {r.provider_name || "—"}
                          {r.provider_affiliated && (
                            <Badge
                              variant="outline"
                              className="ml-1 text-[10px] border-destructive bg-destructive/15 text-destructive"
                            >
                              related
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">
                          {r.acknowledged_at ? (
                            <>
                              {format(parseISO(r.acknowledged_at), "dd MMM yy")}
                              <span className="block text-[11px] text-muted-foreground">
                                {VIA_LABEL[r.acknowledged_via ?? ""] ?? r.acknowledged_via ?? ""}
                              </span>
                            </>
                          ) : (
                            <Badge variant="outline" className="text-[10px] border-destructive bg-destructive/15 text-destructive">
                              shown, not acknowledged
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {r.created_by_name || "—"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
