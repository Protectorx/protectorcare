import { useQuery } from "@tanstack/react-query";
import { QueryError } from "@/components/QueryError";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Loader2, FileText, Eye } from "lucide-react";
import { toast } from "sonner";
import { QUALIFICATION_LABELS, type QualificationType } from "@/hooks/use-employee-qualifications";
import { QualificationStatusBadge } from "@/components/employees/QualificationStatusBadge";
import { worstStatus, QUALIFICATION_STATUS_CONFIG } from "@/lib/qualification-status";
import { dbRpc } from "@/integrations/supabase/db";
import { AuditorEmployeeDocuments } from "@/components/auditor/AuditorEmployeeDocuments";

interface AuditorEmployee {
  id: string;
  full_name: string;
  email: string | null;
  schads_level: number | null;
  schads_employment_type: string | null;
  is_active: boolean;
  compliance_grace_until: string | null;
}

interface AuditorQual {
  id: string;
  qualification_type: QualificationType;
  qualification_number: string | null;
  issuing_state: string | null;
  expiry_date: string;
  document_url: string | null;
  is_expired: boolean;
}

export function AuditorEmployeesTab({ tenantId }: { tenantId: string; accessToken?: string | null }) {
  const [openId, setOpenId] = useState<string | null>(null);

  const { data: employees, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["auditor-employees", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc("list_tenant_employees_for_auditor", {
        _tenant_id: tenantId,
      });
      if (error) throw error;
      return (data ?? []) as unknown as AuditorEmployee[];
    },
    enabled: !!tenantId,
  });

  const { data: qualsByEmp, error: qualsError } = useQuery({
    queryKey: ["auditor-employees-quals-summary", tenantId, employees?.map((e) => e.id)],
    queryFn: async () => {
      const map: Record<string, AuditorQual[]> = {};
      for (const e of employees ?? []) {
        const { data, error } = await dbRpc("list_employee_qualifications_for_auditor", {
          _employee_id: e.id,
        });
        if (error) throw error;
        map[e.id] = (data ?? []) as unknown as AuditorQual[];
      }
      return map;
    },
    enabled: !!employees?.length,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-40">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) return <QueryError what="employees" error={error} onRetry={() => void refetch()} retrying={isFetching} />;

  return (
    <>
      {qualsError && <QueryError compact what="qualification summaries" error={qualsError} />}
      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b bg-muted/50">
                <tr>
                  <th className="text-left p-3">Name</th>
                  <th className="text-left p-3">SCHADS</th>
                  <th className="text-left p-3">Qualifications</th>
                  <th className="text-left p-3">Compliance</th>
                  <th className="text-left p-3"></th>
                </tr>
              </thead>
              <tbody>
                {(employees ?? []).map((e) => {
                  const quals = qualsByEmp?.[e.id] ?? [];
                  const status = worstStatus(quals.map((q) => q.expiry_date));
                  return (
                    <tr key={e.id} className="border-b hover:bg-muted/30">
                      <td className="p-3 font-medium">{e.full_name}</td>
                      <td className="p-3">{e.schads_level ? `Level ${e.schads_level}` : "—"}</td>
                      <td className="p-3">
                        {qualsError ? <span className="text-xs text-destructive">—</span> : <Badge variant="secondary">{quals.length}</Badge>}
                      </td>
                      <td className="p-3">
                        {qualsError ? (
                          <span className="text-xs text-destructive">Not loaded</span>
                        ) : status === null ? (
                          <span className="text-xs text-muted-foreground">No quals recorded</span>
                        ) : (
                          <Badge variant="outline" className={QUALIFICATION_STATUS_CONFIG[status].className}>
                            {QUALIFICATION_STATUS_CONFIG[status].label}
                          </Badge>
                        )}
                      </td>
                      <td className="p-3">
                        <Button size="sm" variant="outline" onClick={() => setOpenId(e.id)}>
                          <Eye className="h-3 w-3 mr-1" /> View
                        </Button>
                      </td>
                    </tr>
                  );
                })}
                {(!employees || employees.length === 0) && (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-muted-foreground">
                      No employees found
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Sheet open={!!openId} onOpenChange={(o) => !o && setOpenId(null)}>
        <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
          <SheetHeader>
            <SheetTitle>
              {employees?.find((e) => e.id === openId)?.full_name ?? "Employee"} — Qualifications & documents
            </SheetTitle>
          </SheetHeader>
          <div className="mt-4 space-y-2">
            {(qualsByEmp?.[openId ?? ""] ?? []).map((q) => (
              <div key={q.id} className="border rounded-md p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-sm truncate">
                    {QUALIFICATION_LABELS[q.qualification_type] ?? q.qualification_type}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Expires {new Date(q.expiry_date).toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" })}
                    {q.qualification_number ? ` • ${q.qualification_number}` : ""}
                    {q.issuing_state ? ` • ${q.issuing_state}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <QualificationStatusBadge expiryDate={q.expiry_date} />
                  {q.document_url && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        const { data: sess } = await supabase.auth.getSession();
                        const token = sess.session?.access_token;
                        if (!token) { toast.error("Not signed in"); return; }
                        const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/qualification-signed-url`;
                        const res = await fetch(url, {
                          method: "POST",
                          headers: {
                            "Content-Type": "application/json",
                            Authorization: `Bearer ${token}`,
                            apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string,
                          },
                          body: JSON.stringify({ qualification_id: q.id }),
                        });
                        const j = await res.json().catch(() => ({}));
                        if (res.ok && j.signed_url) window.open(j.signed_url, "_blank", "noopener");
                        else toast.error(j.error || "Could not open document");
                      }}
                    >
                      <FileText className="h-3 w-3 mr-1" /> View
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {!qualsError && (qualsByEmp?.[openId ?? ""] ?? []).length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-8">No qualifications recorded.</p>
            )}
          </div>
          {openId && <AuditorEmployeeDocuments employeeId={openId} />}
        </SheetContent>
      </Sheet>
    </>
  );
}
