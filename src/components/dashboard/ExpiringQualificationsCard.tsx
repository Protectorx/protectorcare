import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { ShieldAlert } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { QUALIFICATION_LABELS, type QualificationType } from "@/hooks/use-employee-qualifications";
import { QualificationStatusBadge } from "@/components/employees/QualificationStatusBadge";
import { NOT_COMPUTABLE, NOT_COMPUTABLE_TITLE } from "@/lib/metric-format";

interface ExpiringRow {
  id: string;
  qualification_type: QualificationType;
  expiry_date: string;
  employee_id: string;
  employees: { full_name: string } | null;
}

function fmt(d: string) {
  return new Date(d).toLocaleDateString("en-AU", { day: "2-digit", month: "short" });
}

export function ExpiringQualificationsCard() {
  const { tenant } = useAuth();
  const { data, isLoading, isError } = useQuery({
    queryKey: ["dashboard-expiring-quals", tenant?.id],
    queryFn: async (): Promise<ExpiringRow[]> => {
      const today = new Date().toISOString().split("T")[0];
      const in30 = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
      const { data, error } = await supabase
        .from("employee_qualifications")
        .select("id, qualification_type, expiry_date, employee_id, employees(full_name)")
        .eq("tenant_id", tenant!.id)
        .gte("expiry_date", today)
        .lte("expiry_date", in30)
        .is("deleted_at", null)
        .order("expiry_date", { ascending: true });
      if (error) throw error;
      return (data ?? []) as unknown as ExpiringRow[];
    },
    enabled: !!tenant?.id,
    staleTime: 60_000,
  });

  const rows = data ?? [];

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-warning-emphasis" /> Expiring this month
        </CardTitle>
        <CardDescription className="text-xs">
          {isLoading
            ? "Loading…"
            : isError
              ? "Qualifications could not be loaded"
              : rows.length === 0
                ? "No qualifications expiring in the next 30 days"
                : `${rows.length} qualification${rows.length === 1 ? "" : "s"} expiring soon`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading || isError ? (
          // Not "All up to date" — we do not know yet (still loading) or the query failed.
          <p className="text-xs text-muted-foreground py-4 text-center" title={NOT_COMPUTABLE_TITLE}>
            {isError ? "Not computable — qualifications failed to load." : NOT_COMPUTABLE}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-xs text-muted-foreground py-4 text-center">All up to date.</p>
        ) : (
          <ul className="space-y-2">
            {rows.slice(0, 5).map((q) => (
              <li key={q.id} className="flex items-center justify-between gap-2 text-xs">
                <Link
                  to={`/hr/employees/${q.employee_id}`}
                  className="truncate hover:underline min-w-0 flex-1"
                >
                  <span className="font-medium">{q.employees?.full_name ?? "—"}</span>{" "}
                  <span className="text-muted-foreground">
                    — {QUALIFICATION_LABELS[q.qualification_type] ?? q.qualification_type}
                  </span>
                </Link>
                <div className="flex items-center gap-2 shrink-0">
                  <QualificationStatusBadge expiryDate={q.expiry_date} />
                  <span className="text-muted-foreground tabular-nums">{fmt(q.expiry_date)}</span>
                </div>
              </li>
            ))}
            {rows.length > 5 && (
              <li className="text-xs text-muted-foreground text-center pt-1">
                +{rows.length - 5} more
              </li>
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
