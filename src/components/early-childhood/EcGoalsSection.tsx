// The child's goals, each split into what each discipline works on. The key worker (or staff) writes the parts with
// the family: the strategy, who leads it, and the everyday routine the family practises it in.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import {
  EC_DISCIPLINES, disciplineLabel, ecApi, type EcGoal, type EcGoalPart, type EcWorkspace,
} from "@/lib/early-childhood";

const NOBODY = "__nobody__";

export function EcGoalsSection({ ws }: { ws: EcWorkspace }) {
  return (
    <section className="space-y-3" aria-label="Goals by discipline">
      <div>
        <h3 className="font-medium">Goals by discipline</h3>
        <p className="text-sm text-muted-foreground">
          The child's reviewed goals from their active plan. Each discipline's part says what it works on and where the family practises it.
        </p>
      </div>
      {ws.goals.length === 0 ? (
        <p className="text-sm text-muted-foreground">No reviewed goals on an active plan. Add the goals under Care Plans first.</p>
      ) : ws.goals.map((g) => <GoalCard key={g.id} ws={ws} goal={g} />)}
    </section>
  );
}

function GoalCard({ ws, goal }: { ws: EcWorkspace; goal: EcGoal }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{goal.goal_text}</p>
        {goal.status !== "active" && <Badge variant="secondary">{goal.status}</Badge>}
      </div>
      {goal.parts.length === 0 ? (
        <p className="text-sm text-muted-foreground">Not split across the team yet.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {goal.parts.map((p) => editing === p.id ? (
            <li key={p.id}><PartForm ws={ws} goal={goal} part={p} onDone={() => setEditing(null)} /></li>
          ) : (
            <li key={p.id} className="flex flex-wrap items-start gap-2">
              <span className="font-medium">{disciplineLabel(p.discipline)}</span>
              {p.owner_name ? <span className="text-muted-foreground">({p.owner_name})</span> : null}
              <span>{p.strategy}{p.routine ? `. Practised in: ${p.routine}` : ""}</span>
              {p.status !== "active" && <Badge variant="secondary">{p.status}</Badge>}
              {ws.can_lead && (
                <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => setEditing(p.id)}
                        aria-label={`Edit the ${disciplineLabel(p.discipline)} part`}>
                  Edit
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {ws.can_lead && (adding
        ? <PartForm ws={ws} goal={goal} part={null} onDone={() => setAdding(false)} />
        : <Button size="sm" variant="outline" onClick={() => setAdding(true)}>Add a discipline's part</Button>)}
    </div>
  );
}

function PartForm({ ws, goal, part, onDone }: { ws: EcWorkspace; goal: EcGoal; part: EcGoalPart | null; onDone: () => void }) {
  const qc = useQueryClient();
  const [discipline, setDiscipline] = useState(part?.discipline ?? "");
  const [owner, setOwner] = useState(part?.owner_employee_id ?? NOBODY);
  const [strategy, setStrategy] = useState(part?.strategy ?? "");
  const [routine, setRoutine] = useState(part?.routine ?? "");
  const [status, setStatus] = useState<EcGoalPart["status"]>(part?.status ?? "active");
  const team = ws.team.filter((m) => m.discipline);
  const save = useMutation({
    mutationFn: () => ecApi.saveGoalPart({
      partId: part?.id ?? null, goalId: goal.id, discipline, ownerEmployeeId: owner === NOBODY ? null : owner,
      strategy: strategy.trim(), routine: routine.trim() || null, status,
    }),
    onSuccess: () => {
      toast.success("Goal part saved");
      qc.invalidateQueries({ queryKey: ["ec_workspace", ws.client_id] });
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const blocked = !discipline ? "Choose the discipline first." : !strategy.trim() ? "Describe the strategy first." : null;

  return (
    <div className="space-y-2 rounded-md bg-muted/40 p-2">
      <div className="flex flex-wrap gap-2">
        <div className="space-y-1">
          <Label className="text-xs">Discipline</Label>
          <Select value={discipline} onValueChange={setDiscipline}>
            <SelectTrigger className="w-48" aria-label="Discipline of this part"><SelectValue placeholder="Discipline" /></SelectTrigger>
            <SelectContent>
              {EC_DISCIPLINES.map((d) => <SelectItem key={d} value={d}>{disciplineLabel(d)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Who leads it</Label>
          <Select value={owner} onValueChange={setOwner}>
            <SelectTrigger className="w-48" aria-label="Who leads this part"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NOBODY}>Not set</SelectItem>
              {team.map((m) => <SelectItem key={m.employee_id} value={m.employee_id}>{m.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {part && (
          <div className="space-y-1">
            <Label className="text-xs">Status</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as EcGoalPart["status"])}>
              <SelectTrigger className="w-36" aria-label="Status of this part"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="achieved">Achieved</SelectItem>
                <SelectItem value="stopped">Stopped</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      <div className="space-y-1">
        <Label className="text-xs" htmlFor={`strategy-${goal.id}-${part?.id ?? "new"}`}>Strategy</Label>
        <Textarea id={`strategy-${goal.id}-${part?.id ?? "new"}`} maxLength={2000} rows={2} value={strategy}
                  onChange={(e) => setStrategy(e.target.value)} placeholder="What this discipline works on toward the goal" />
      </div>
      <div className="space-y-1">
        <Label className="text-xs" htmlFor={`routine-${goal.id}-${part?.id ?? "new"}`}>Everyday routine</Label>
        <Input id={`routine-${goal.id}-${part?.id ?? "new"}`} maxLength={500} value={routine}
               onChange={(e) => setRoutine(e.target.value)} placeholder="e.g. family dinner, bath time, kindy drop-off" />
      </div>
      <div className="flex gap-2">
        <span title={blocked ?? "Save this part"} className="inline-flex">
          <Button size="sm" disabled={!!blocked || save.isPending} onClick={() => save.mutate()}>Save part</Button>
        </span>
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}
