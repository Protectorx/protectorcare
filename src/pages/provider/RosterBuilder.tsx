// Roster builder (Provider Operations) — Desktop design → Provider → "Roster builder". Since 2026-10-27
// this is the Schedule (the same calendar as Client Management → Operations → Schedule and /planning
// Week): award checks on every shift, Publish refused while a blocking flag remains, add / move /
// fill shifts in place. Shift-swap approvals stay above it.
import { Helmet } from "react-helmet-async";
import { ModuleHeader } from "@/components/ModuleHeader";
import { useAuth } from "@/contexts/AuthContext";
import { ShiftSwapRequests } from "@/components/provider/ShiftSwapRequests";
import { ScheduleView } from "@/components/schedule/ScheduleView";

export default function RosterBuilder() {
  const { isReadOnly } = useAuth();
  return (
    <div className="space-y-5">
      <Helmet><title>Roster builder — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Roster builder"
        description="SCHADS checks run on every change. Add, move and fill shifts on the calendar; publish a week once nothing blocks it."
      />
      <ShiftSwapRequests readOnly={!!isReadOnly} />
      <ScheduleView />
    </div>
  );
}
