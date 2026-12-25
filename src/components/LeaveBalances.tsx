import { orgToday } from "@/lib/org-date";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, Wallet } from "lucide-react";
import { computeLeaveBalances, type LeaveBalance } from "@/lib/leave-engine";
import { fetchHolidayDates, jurisdictionFromTimezone } from "@/lib/holidays";

interface EmpRow { id: string; full_name: string | null; hire_date: string | null; schads_employment_type: string | null; }
interface LeaveRow { employee_id: string; type: string | null; start_date: string; end_date: string; status: string | null; }

const kindOf = (bs: LeaveBalance[], k: LeaveBalance["kind"]) => bs.find((b) => b.kind === k);

/**
 * SCHADS/NES leave balances per worker (roadmap #3). Computes annual / personal-carer's / LSL
 * balances live from hire date + employment type + approved leave — no stored balance to drift.
 * Public holidays are excluded from taken-day counting once the holiday calendar feeds in.
 */
export default function LeaveBalances() {
  const { tenant } = useAuth();
  const today = orgToday();

  const { data: employees = [], isLoading: le } = useQuery({
    queryKey: ["leave_balance_employees", tenant?.id],
    queryFn: async (): Promise<EmpRow[]> => {
      const { data, error } = await dbUntyped
        .from("employees")
        .select("id, full_name, hire_date, schads_employment_type")
        .eq("tenant_id", tenant!.id)
        .is("deleted_at", null)
        .order("full_name");
      if (error) throw error;
      return (data ?? []) as EmpRow[];
    },
    enabled: !!tenant,
  });

  const { data: holidays = [], error: holidaysError } = useQuery({
    queryKey: ["leave_holidays", tenant?.id],
    queryFn: async (): Promise<string[]> => fetchHolidayDates(jurisdictionFromTimezone((tenant as { timezone?: string } | null)?.timezone)),
    enabled: !!tenant,
  });

  const { data: leaves = [], isLoading: ll } = useQuery({
    queryKey: ["leave_balance_leaves", tenant?.id],
    queryFn: async (): Promise<LeaveRow[]> => {
      const { data, error } = await dbUntyped
        .from("leave_requests")
        .select("employee_id, type, start_date, end_date, status")
        .eq("tenant_id", tenant!.id)
        .eq("status", "approved");
      if (error) throw error;
      return (data ?? []) as LeaveRow[];
    },
    enabled: !!tenant,
  });

  const rows = useMemo(() => {
    const byEmp = new Map<string, LeaveRow[]>();
    for (const l of leaves) {
      const arr = byEmp.get(l.employee_id) ?? [];
      arr.push(l);
      byEmp.set(l.employee_id, arr);
    }
    return employees.map((e) => ({
      emp: e,
      balances: computeLeaveBalances(
        { hireDate: e.hire_date, employmentType: e.schads_employment_type },
        byEmp.get(e.id) ?? [],
        today,
        holidays,
      ),
    }));
  }, [employees, leaves, today, holidays]);

  if (le || ll) return <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><Wallet className="h-4 w-4" /> Leave balances</CardTitle>
      </CardHeader>
      <CardContent className="p-0 overflow-x-auto">
        {holidaysError && (
          <p role="alert" className="px-4 py-2 text-xs text-destructive">{(holidaysError as Error).message} Balances below don't exclude public holidays until it loads.</p>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Worker</TableHead>
              <TableHead className="text-right">Annual</TableHead>
              <TableHead className="text-right">Personal / carer's</TableHead>
              <TableHead className="text-right">Long service</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No workers</TableCell></TableRow>
            ) : rows.map(({ emp, balances }) => {
              const a = kindOf(balances, "annual");
              const p = kindOf(balances, "personal");
              const l = kindOf(balances, "long_service");
              const cell = (b?: LeaveBalance) => b
                ? <span className={b.balanceHours < 0 ? "text-destructive font-medium" : ""}>{b.balanceDays}d <span className="text-xs text-muted-foreground">({b.balanceHours}h)</span></span>
                : "—";
              return (
                <TableRow key={emp.id}>
                  <TableCell className="font-medium text-sm">{emp.full_name || "—"}</TableCell>
                  <TableCell className="text-right text-sm">{cell(a)}</TableCell>
                  <TableCell className="text-right text-sm">{cell(p)}</TableCell>
                  <TableCell className="text-right text-sm">{cell(l)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <p className="px-4 py-2 text-[11px] text-muted-foreground">
          NES minimums: annual 4 wks/yr, personal/carer's 10 days/yr. Long service default 13 wks after 10 yrs
          (state-specific — confirm per state). Part-time accrues pro-rata; casuals accrue no paid leave.
        </p>
      </CardContent>
    </Card>
  );
}
