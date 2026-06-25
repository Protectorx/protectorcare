import { supabase } from "@/integrations/supabase/client";

/**
 * Time Off → Payroll: Calculate leave hours for an employee in a payroll period.
 * Used during payroll generation to account for paid/unpaid leave.
 */
export async function getLeaveHoursForPeriod(
  tenantId: string,
  employeeId: string,
  periodStart: string,
  periodEnd: string
): Promise<{ paidLeaveHours: number; unpaidLeaveHours: number }> {
  try {
    const { data: leaves, error } = await supabase
      .from("leave_requests")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("employee_id", employeeId)
      .eq("status", "approved")
      .lte("start_date", periodEnd)
      .gte("end_date", periodStart);

    if (error || !leaves) return { paidLeaveHours: 0, unpaidLeaveHours: 0 };

    let paidLeaveHours = 0;
    let unpaidLeaveHours = 0;

    for (const leave of leaves) {
      const start = new Date(Math.max(new Date(leave.start_date).getTime(), new Date(periodStart).getTime()));
      const end = new Date(Math.min(new Date(leave.end_date).getTime(), new Date(periodEnd).getTime()));
      const days = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86400000) + 1);
      const hours = days * 8;

      const leaveType = String(leave.type || "");
      if (leaveType.toLowerCase().includes("unpaid")) {
        unpaidLeaveHours += hours;
      } else {
        paidLeaveHours += hours;
      }
    }

    return { paidLeaveHours, unpaidLeaveHours };
  } catch (err) {
    console.error("TimeOff→Payroll leave calculation failed:", err);
    return { paidLeaveHours: 0, unpaidLeaveHours: 0 };
  }
}
