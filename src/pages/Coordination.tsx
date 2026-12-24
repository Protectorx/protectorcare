import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { AlertTriangle, ArrowLeft, HeartHandshake, Search } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import CarePlansTab from "@/components/client-management/CarePlansTab";
import GoalsTracker from "@/components/client-management/GoalsTracker";
import CarePlanSupportsEditor from "@/components/client-management/CarePlanSupportsEditor";
import EMARTab from "@/components/client-management/EMARTab";
import RiskAssessmentsTab from "@/components/client-management/RiskAssessmentsTab";
import ObservationsTab from "@/components/client-management/ObservationsTab";
import CoordinationRisksTab from "@/components/client-management/CoordinationRisksTab";
import { useCaseload, useClientOverview, useClientTimeline, useCoordinationAccess } from "@/hooks/use-coordination";
import { useUrlTab } from "@/hooks/use-url-tab";
import {
  filterCaseload, formatDate, formatMoney, formatWindow, planStatusLabel, sortAlerts, sortCaseload,
  type CaseloadAlert, type CaseloadRow, type FundingLine,
} from "@/lib/coordination";
import { cn } from "@/lib/utils";

const ALERT_CLASS: Record<string, string> = {
  high: "border-destructive/40 bg-destructive/10 text-destructive",
  medium: "border-warning/40 bg-warning/10 text-warning-emphasis",
  low: "border-border bg-muted text-muted-foreground",
};

function AlertChip({ a }: { a: CaseloadAlert }) {
  return <span className={cn("inline-flex items-center border px-1.5 py-0.5 text-[11px] leading-none", ALERT_CLASS[a.severity] ?? ALERT_CLASS.low)}>{a.label}</span>;
}

/**
 * Coordination — the in-tenant support coordinator's workspace. Reachable by anyone holding a
 * coordinator assignment, whatever their app role: the caseload and each participant's record come
 * from SECURITY DEFINER RPCs gated on an ACTIVE assignment (coordinator_caseload,
 * coordinator_client_overview, coordinator_client_timeline); plan, goal, support and medication
 * edits go through the table paths release #40 opened to assigned coordinators (amend, never delete).
 */
export default function Coordination() {
  const [params, setParams] = useSearchParams();
  const clientId = params.get("client");
  const { data: rows = [], isLoading, error, refetch, isFetching } = useCaseload();
  const { data: access } = useCoordinationAccess();
  const [search, setSearch] = useState("");

  const sorted = useMemo(() => sortCaseload(rows), [rows]);
  const shown = useMemo(() => filterCaseload(sorted, search), [sorted, search]);
  const selected = rows.find((r) => r.client_id === clientId && r.assignment_status === "current") ?? null;
  const current = rows.filter((r) => r.assignment_status === "current");
  const needAttention = current.filter((r) => (r.alerts ?? []).some((a) => a.severity === "high")).length;

  const open = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("client", id); else next.delete("client");
    // a tab named by an earlier link (?tab=risks) is not carried to the next participant
    next.delete("tab");
    setParams(next);
  };

  return (
    <>
      <Helmet><title>Coordination | ProtectorCare</title></Helmet>
      <div className="space-y-5">
        <ModuleHeader
          kicker="Support coordination"
          title="Coordination"
          icon={HeartHandshake}
          description="Participants you coordinate: their plans, goals, supports and medication chart. You can amend them; managers approve uploaded plans and set up funding."
          actions={access?.is_support_worker ? <Button asChild variant="outline" size="sm"><Link to="/worker">My shifts</Link></Button> : undefined}
        />

        {error ? (
          <QueryError what="your caseload" error={error} onRetry={() => void refetch()} retrying={isFetching} />
        ) : isLoading ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Loading your caseload…</p>
        ) : rows.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center">
              <p className="font-medium">You aren't coordinating any participants right now.</p>
              <p className="mt-1 text-sm text-muted-foreground">
                A manager assigns participants to coordinators from Client Management. Assignments show here as soon as they start.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
            <div className={cn("space-y-3", selected && "hidden lg:block")}>
              <div className="grid grid-cols-2 gap-2">
                <Card><CardContent className="p-3"><div className="text-2xl font-bold tabular-nums">{current.length}</div><div className="text-xs text-muted-foreground">Participants</div></CardContent></Card>
                <Card><CardContent className="p-3"><div className={cn("text-2xl font-bold tabular-nums", needAttention > 0 && "text-destructive")}>{needAttention}</div><div className="text-xs text-muted-foreground">Need attention</div></CardContent></Card>
              </div>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-8" placeholder="Search caseload…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search caseload" />
              </div>
              <ul className="space-y-2" aria-label="Caseload">
                {shown.length === 0 && <li className="py-4 text-center text-sm text-muted-foreground">No participant matches “{search}”.</li>}
                {shown.map((r) => <CaseloadItem key={r.assignment_id} r={r} active={r.client_id === clientId} onOpen={() => open(r.client_id)} />)}
              </ul>
            </div>

            <div className="min-w-0">
              {selected ? (
                <ClientRecord key={selected.client_id} row={selected} onBack={() => open(null)} />
              ) : clientId ? (
                <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
                  That participant isn't on your current caseload (the assignment may have ended or not started yet).
                </CardContent></Card>
              ) : (
                <Card className="hidden lg:block"><CardContent className="py-16 text-center text-sm text-muted-foreground">
                  Choose a participant to open their record.
                </CardContent></Card>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function CaseloadItem({ r, active, onOpen }: { r: CaseloadRow; active: boolean; onOpen: () => void }) {
  const upcoming = r.assignment_status === "upcoming";
  const alerts = sortAlerts(r.alerts);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        disabled={upcoming}
        aria-current={active ? "true" : undefined}
        className={cn(
          "w-full border-2 bg-card p-3 text-left transition-colors",
          active ? "border-primary" : "border-border hover:border-foreground/40",
          upcoming && "cursor-not-allowed opacity-70",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate font-semibold">{r.client_name}</div>
            <div className="text-xs text-muted-foreground">
              {r.segment === "aged_care" ? "Aged care" : "NDIS"} · {upcoming ? `Starts ${formatDate(r.start_date)}` : planStatusLabel(r)}
              {!upcoming && r.plan_end_date ? ` · ends ${formatDate(r.plan_end_date)}` : ""}
            </div>
          </div>
          {alerts.some((a) => a.severity === "high") && <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-label="Needs attention" />}
        </div>
        {!upcoming && alerts.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">{alerts.slice(0, 3).map((a) => <AlertChip key={a.code} a={a} />)}</div>
        )}
      </button>
    </li>
  );
}

const RECORD_TABS = ["plan", "goals", "meds", "risks", "observations", "crisis", "timeline", "funding"];

function ClientRecord({ row, onBack }: { row: CaseloadRow; onBack: () => void }) {
  const { data: overview, error, refetch, isFetching, isLoading } = useClientOverview(row.client_id);
  // ?tab= opens a tab directly (the risk-assessment review alert links to ?tab=risks), also when this record is open
  const [tab, setTab] = useState("plan");
  useUrlTab((t) => { if (RECORD_TABS.includes(t)) setTab(t); });
  const alerts = sortAlerts(row.alerts);

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" className="lg:hidden" onClick={onBack}><ArrowLeft className="mr-1 h-4 w-4" />Caseload</Button>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="text-xl">{row.client_name}{row.preferred_name ? ` (${row.preferred_name})` : ""}</CardTitle>
              <CardDescription>
                {row.segment === "aged_care" ? "Aged care" : "NDIS"}
                {overview?.client.identifier_mask ? ` · ${overview.client.identifier_mask}` : ""}
                {overview?.client.primary_disability ? ` · ${overview.client.primary_disability}` : ""}
                {` · You coordinate ${formatWindow(row.start_date, row.end_date).replace(/^From/, "from")}`}
              </CardDescription>
            </div>
            <Badge variant={row.plan_id ? "default" : "secondary"}>{planStatusLabel(row)}</Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 pt-0">
          {alerts.length > 0 && <div className="flex flex-wrap gap-1">{alerts.map((a) => <AlertChip key={a.code} a={a} />)}</div>}
          {error ? (
            <QueryError compact what="this participant's details" error={error} onRetry={() => void refetch()} retrying={isFetching} />
          ) : isLoading ? (
            <p className="text-sm text-muted-foreground">Loading details…</p>
          ) : overview && (
            <div className="text-sm">
              <span className="font-medium">Allergies: </span>
              {overview.allergies.length === 0
                ? <span className="text-muted-foreground">none recorded</span>
                : <span className="text-destructive">{overview.allergies.map((a) => `${a.allergen}${a.severity && a.severity !== "unknown" ? ` (${a.severity})` : ""}`).join(" · ")}</span>}
            </div>
          )}
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex h-auto flex-wrap justify-start">
          <TabsTrigger value="plan">Care plan</TabsTrigger>
          <TabsTrigger value="goals">Goals &amp; supports</TabsTrigger>
          <TabsTrigger value="meds">Medication chart</TabsTrigger>
          <TabsTrigger value="risks">Risk assessments</TabsTrigger>
          <TabsTrigger value="observations">Observations</TabsTrigger>
          <TabsTrigger value="crisis">Crisis &amp; risk</TabsTrigger>
          <TabsTrigger value="timeline">Notes &amp; timeline</TabsTrigger>
          <TabsTrigger value="funding">Funding</TabsTrigger>
        </TabsList>
        <TabsContent value="plan" className="mt-4">
          <CarePlansTab key={row.client_id} clientId={row.client_id} segment={row.segment ?? undefined} coordinatorMode />
        </TabsContent>
        <TabsContent value="goals" className="mt-4 space-y-4">
          {row.plan_id ? (
            <>
              <p className="text-sm text-muted-foreground">
                Current plan: {formatWindow(row.plan_start_date, row.plan_end_date)}. Other plans' goals are under Care plan → Goals &amp; supports.
              </p>
              <GoalsTracker key={`g-${row.plan_id}`} carePlanId={row.plan_id} />
              <CarePlanSupportsEditor key={`s-${row.plan_id}`} carePlanId={row.plan_id} />
            </>
          ) : (
            <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">
              No active care plan yet — add one under Care plan, then its goals and supports.
            </CardContent></Card>
          )}
        </TabsContent>
        <TabsContent value="meds" className="mt-4">
          <EMARTab key={row.client_id} clientId={row.client_id} chartOnly />
        </TabsContent>
        <TabsContent value="risks" className="mt-4">
          <RiskAssessmentsTab key={row.client_id} clientId={row.client_id} />
        </TabsContent>
        <TabsContent value="observations" className="mt-4">
          <ObservationsTab key={row.client_id} clientId={row.client_id} />
        </TabsContent>
        <TabsContent value="crisis" className="mt-4">
          <CoordinationRisksTab key={row.client_id} clientId={row.client_id} />
        </TabsContent>
        <TabsContent value="timeline" className="mt-4">
          <Timeline clientId={row.client_id} />
        </TabsContent>
        <TabsContent value="funding" className="mt-4">
          <Funding lines={overview?.funding} error={error} loading={isLoading} onRetry={() => void refetch()} retrying={isFetching} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Timeline({ clientId }: { clientId: string }) {
  const { data: items = [], isLoading, error, refetch, isFetching } = useClientTimeline(clientId);
  if (error) return <QueryError what="notes and timeline" error={error} onRetry={() => void refetch()} retrying={isFetching} />;
  if (isLoading) return <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>;
  if (items.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">No notes, visits or incidents recorded yet.</p>;
  return (
    <ol className="space-y-2" aria-label="Timeline">
      {items.map((i) => (
        <li key={`${i.kind}-${i.item_id}`} className="border-l-2 border-border pl-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className={cn("text-sm font-medium", i.kind === "incident" && "text-destructive")}>{i.title}</span>
            <span className="text-xs text-muted-foreground">{formatDate(i.occurred_at)}</span>
          </div>
          {i.body && <p className="whitespace-pre-line text-sm text-muted-foreground">{i.body}</p>}
          {i.author && <p className="text-xs text-muted-foreground">{i.author}</p>}
        </li>
      ))}
    </ol>
  );
}

function Funding({ lines, error, loading, onRetry, retrying }: {
  lines: FundingLine[] | undefined; error: unknown; loading: boolean; onRetry: () => void; retrying: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Funding</CardTitle>
        <CardDescription>Read-only. A manager sets up funding — ask them if a budget is missing or wrong.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {error ? (
          <div className="p-4"><QueryError what="funding" error={error} onRetry={onRetry} retrying={retrying} /></div>
        ) : loading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        ) : !lines || lines.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No funding set up for this participant yet — a manager sets up funding.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">Allocated</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Spent</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Committed</TableHead>
                <TableHead className="text-right">Remaining</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>
                    <div className="font-medium">{l.category || l.code || "Funding"}</div>
                    <div className="text-xs text-muted-foreground">{formatWindow(l.effective_from, l.effective_until)}</div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(l.allocated != null ? Number(l.allocated) : null)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{formatMoney(l.spent != null ? Number(l.spent) : null)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{formatMoney(l.committed != null ? Number(l.committed) : null)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", Number(l.remaining) < 0 && "text-destructive")}>{formatMoney(l.remaining != null ? Number(l.remaining) : null)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
