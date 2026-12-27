// The child's early childhood team. Staff add a practitioner, set their discipline and qualification, and name the
// key worker the family chose; everyone else sees the team. The server checks every change (staff only, one key
// worker, an NDIS child younger than 9).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import {
  EC_DISCIPLINES, disciplineLabel, ecApi, type EcTeamMember, type EcWorkspace,
} from "@/lib/early-childhood";
import RegisterFindingNotice from "@/components/schedule/RegisterFindingNotice";
import { useRegisterFindings } from "@/hooks/use-register-findings";
import type { RegisterFinding } from "@/lib/register-findings";

const NONE = "__none__";

export function EcTeamSection({ ws }: { ws: EcWorkspace }) {
  const team = ws.team.filter((m) => m.discipline);
  const others = ws.team.filter((m) => !m.discipline);
  const keyWorker = team.find((m) => m.is_key_worker);
  // Q41: why a practitioner with a banning order in force is refused (the server refuses them, 20261228033300),
  // or a warning for any other record a register check found.
  const registerFindings = useRegisterFindings();
  // The editor rows remount when the server's values change, so they never show a stale discipline or qualification.
  const rowKey = (m: EcTeamMember) => `${m.assignment_id}:${m.discipline ?? ""}:${m.qualification ?? ""}:${m.is_key_worker}`;

  return (
    <section className="space-y-3" aria-label="Early childhood team">
      <div>
        <h3 className="font-medium">Team around the child</h3>
        <p className="text-sm text-muted-foreground">
          {keyWorker && keyWorker.employee_active === false
            ? `${keyWorker.name} is recorded as key worker but is no longer an active employee. Agree a new key worker with the family and name them here.`
            : keyWorker
              ? `${keyWorker.name} is the key worker: the family's main contact, who brings the team's strategies into everyday routines.`
              : "No key worker named. If the family wants one, agree with them who it should be, then name them here."}
        </p>
      </div>
      {team.length === 0 ? (
        <p className="text-sm text-muted-foreground">No practitioners on this child's team yet.</p>
      ) : (
        <ul className="space-y-2">
          {team.map((m) => (
            <li key={rowKey(m)}>
              {ws.can_manage_team ? <MemberEditor ws={ws} member={m} findings={registerFindings.get(m.employee_id) ?? []} /> : <MemberLine member={m} />}
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Also assigned to this child, not on the early childhood team:</p>
          <ul className="space-y-2">
            {others.map((m) => (
              <li key={rowKey(m)}>
                {ws.can_manage_team ? <MemberEditor ws={ws} member={m} findings={registerFindings.get(m.employee_id) ?? []} /> : <MemberLine member={m} />}
              </li>
            ))}
          </ul>
        </div>
      )}
      {ws.can_manage_team && <AddMember ws={ws} registerFindings={registerFindings} />}
    </section>
  );
}

function MemberLine({ member }: { member: EcTeamMember }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium">{member.name}</span>
      <span className="text-muted-foreground">{disciplineLabel(member.discipline)}</span>
      {member.qualification ? <span className="text-muted-foreground">({member.qualification})</span> : null}
      {member.is_key_worker && <Badge>Key worker</Badge>}
      {member.employee_active === false && <Badge variant="outline">No longer active</Badge>}
    </div>
  );
}

function useSaveMember(clientId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ecApi.setTeamMember,
    onSuccess: () => {
      toast.success("Team updated");
      qc.invalidateQueries({ queryKey: ["ec_workspace", clientId] });
      qc.invalidateQueries({ queryKey: ["client_assignments"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

function MemberEditor({ ws, member, findings }: { ws: EcWorkspace; member: EcTeamMember; findings: RegisterFinding[] }) {
  const [discipline, setDiscipline] = useState(member.discipline ?? NONE);
  const [qualification, setQualification] = useState(member.qualification ?? "");
  const save = useSaveMember(ws.client_id);
  const disc = discipline === NONE ? null : discipline;
  const changed = disc !== member.discipline || (qualification.trim() || null) !== (member.qualification ?? null);
  const send = (keyWorker: boolean) =>
    save.mutate({
      clientId: ws.client_id, employeeId: member.employee_id, discipline: disc,
      qualification: qualification.trim() || null, keyWorker,
    });
  // A banning order in force: the server refuses adding them, a new discipline or the key worker role, but taking
  // them off the team stays possible, so Save is left to the server and only naming them key worker is hidden.
  const banned = findings.some((f) => f.blocks);

  return (
    <div className="flex flex-wrap items-end gap-2 rounded-md border p-2">
      <div className="min-w-[10rem] font-medium text-sm">
        {member.name} {member.is_key_worker && <Badge className="ml-1">Key worker</Badge>}
        {member.employee_active === false && <Badge variant="outline" className="ml-1">No longer active</Badge>}
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Discipline</Label>
        <Select value={discipline} onValueChange={setDiscipline}>
          <SelectTrigger className="w-48" aria-label={`Discipline for ${member.name}`}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Not on the team</SelectItem>
            {EC_DISCIPLINES.map((d) => <SelectItem key={d} value={d}>{disciplineLabel(d)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label className="text-xs" htmlFor={`qual-${member.assignment_id}`}>Qualification</Label>
        <Input id={`qual-${member.assignment_id}`} className="w-56" maxLength={200} value={qualification}
               onChange={(e) => setQualification(e.target.value)} placeholder="e.g. Speech Pathologist, CPSP" />
      </div>
      <Button size="sm" variant="outline" disabled={!changed || save.isPending} onClick={() => send(member.is_key_worker && !!disc)}>
        Save
      </Button>
      {ws.eligible && disc && !member.is_key_worker && member.employee_active !== false && !banned && (
        qualification.trim()
          ? <Button size="sm" disabled={save.isPending} onClick={() => send(true)}>Make key worker</Button>
          : <span className="text-xs text-muted-foreground">Add their qualification to make them key worker.</span>
      )}
      {member.is_key_worker && (
        <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => send(false)}>Stop being key worker</Button>
      )}
      {findings.length > 0 && (
        <div className="w-full">
          <RegisterFindingNotice findings={findings} past="added to this child's early childhood team" base="add" />
        </div>
      )}
      {member.employee_active === false && (
        <span className="w-full text-xs text-muted-foreground">
          No longer an active employee: they can only be taken off the team or stop being key worker.
        </span>
      )}
    </div>
  );
}

function AddMember({ ws, registerFindings }: { ws: EcWorkspace; registerFindings: Map<string, RegisterFinding[]> }) {
  const [employeeId, setEmployeeId] = useState("");
  const [discipline, setDiscipline] = useState("");
  const save = useSaveMember(ws.client_id);
  const onTeam = new Set(ws.team.map((m) => m.employee_id));
  const { data: employees = [], isError } = useQuery({
    queryKey: ["employees_active_ec"],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true).order("full_name");
      if (error) throw new Error(error.message);
      return (data ?? []) as Array<{ id: string; full_name: string }>;
    },
  });
  const available = employees.filter((e) => !onTeam.has(e.id));
  const findings = employeeId ? (registerFindings.get(employeeId) ?? []) : [];
  const banned = findings.some((f) => f.blocks);
  const blocked = !employeeId ? "Choose a practitioner first."
    : banned ? "A banning order is in force against this worker. Choose another practitioner."
    : !discipline ? "Choose their discipline first." : null;

  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <Label className="text-xs">Add a practitioner</Label>
        <Select value={employeeId} onValueChange={setEmployeeId}>
          <SelectTrigger className="w-56" aria-label="Practitioner to add"><SelectValue placeholder="Choose a practitioner" /></SelectTrigger>
          <SelectContent emptyText={isError ? "Couldn't load workers" : "Everyone is already on the team"}>
            {available.map((e) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Discipline</Label>
        <Select value={discipline} onValueChange={setDiscipline}>
          <SelectTrigger className="w-48" aria-label="Discipline of the practitioner to add"><SelectValue placeholder="Discipline" /></SelectTrigger>
          <SelectContent>
            {EC_DISCIPLINES.map((d) => <SelectItem key={d} value={d}>{disciplineLabel(d)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <span title={blocked ?? "Add to the child's team"} className="inline-flex">
        <Button size="sm" disabled={!!blocked || save.isPending}
                onClick={() => save.mutate(
                  { clientId: ws.client_id, employeeId, discipline, qualification: null, keyWorker: false },
                  { onSuccess: () => { setEmployeeId(""); setDiscipline(""); } },
                )}>
          Add to team
        </Button>
      </span>
      {employeeId && (
        <div className="w-full">
          <RegisterFindingNotice findings={findings} past="added to this child's early childhood team" base="add" />
        </div>
      )}
    </div>
  );
}
