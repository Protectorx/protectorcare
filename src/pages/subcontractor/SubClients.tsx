import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { agreedService, isBookable, todayIso, useMirrorClients, useSubShifts } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { shortDate } from "./format";

const RECURRENCE: Record<string, string> = { weekly: "Weekly", fortnightly: "Fortnightly", monthly: "Monthly" };

export default function SubClients() {
  const { tenant } = useAuth();
  const navigate = useNavigate();
  const clients = useMirrorClients();
  const ids = useMemo(() => (clients.data ?? []).map((c) => c.id), [clients.data]);
  const shifts = useSubShifts(ids);
  const today = todayIso();

  return (
    <SubcontractorShell
      title="My clients"
      description={`Only the clients ${tenant?.name ?? "you"} brought onboard — other subcontractors’ clients are never visible.`}
    >
      <SectionState
        loading={clients.isLoading}
        error={clients.error}
        empty={clients.data?.length === 0 ? "No clients yet. When PRTCAS activates a client engaged to you, they appear here." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Service</TableHead>
              <TableHead>Schedule</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(clients.data ?? []).map((c) => {
              const mine = (shifts.data ?? []).filter((s) => s.client_id === c.id);
              const next = mine.filter((s) => s.shift_date >= today && s.status === "scheduled")
                .sort((a, b) => a.shift_date.localeCompare(b.shift_date))[0];
              const recurring = mine.find((s) => s.is_recurring && s.recurrence_pattern);
              const service = agreedService(mine, c.id);
              const bookable = isBookable(c);
              return (
                <TableRow key={c.id}>
                  <TableCell className="text-[13px] font-semibold">{c.name}</TableCell>
                  <TableCell className="text-[13px]">
                    {service ? (service.service_type ?? service.ndis_support_item_number) : <span className="text-muted-foreground">No service on record</span>}
                  </TableCell>
                  <TableCell className="text-[13px]">
                    {[recurring ? (RECURRENCE[recurring.recurrence_pattern!] ?? recurring.recurrence_pattern) : null,
                      next ? `next ${shortDate(next.shift_date)}` : null].filter(Boolean).join(" · ") || "—"}
                  </TableCell>
                  <TableCell>
                    <Tag tone={bookable ? "neutral" : "outline"}>{bookable ? "Active" : `Paused${c.status ? ` — ${c.status}` : ""}`}</Tag>
                  </TableCell>
                  <TableCell className="text-right">
                    {bookable && (
                      <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => navigate(`/provider-portal/shifts?book=${c.id}`)}>
                        Book service
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </SectionState>
    </SubcontractorShell>
  );
}
