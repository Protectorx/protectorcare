import { useState, useEffect, useRef, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import {
  getAgents, updateAgentStatus, getAgentActions, getAllAgentActions,
  getAgentPlans, getAgentMessages, getAgentMemory,
  getPendingApprovals, getAllApprovals, reviewApproval,
  getAgentScores, getAllScores, getAgentUsage, getUsageSummary,
  ensureDefaultAgents, getDeadLetterEvents,
  getBillingStatus, resumeAgent, getSystemAlerts, resolveAlert, evaluateHealth,
  getBillingSnapshots, generateBillingSnapshot, getExecutionTrace, agentHasChat,
  type Agent, type AgentType, type DeadLetterEvent, type BillingStatus,
  type SystemAlert, type BillingSnapshot,
} from "@/lib/agent-engine";
import { recordAiFeedback } from "@/lib/ai-learning";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Bot, Play, Pause, Activity, MessageSquare, Send, Loader2,
  Target, ShieldCheck, Headphones, ShoppingBag, Zap, Clock,
  AlertTriangle, CheckCircle2, ArrowRight, DollarSign,
  Brain, ListChecks, Shield, Mail, TrendingUp, BarChart3,
  RotateCw, Skull, CircuitBoard, CreditCard, RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import ReactMarkdown from "react-markdown";
import { ModuleHeader } from "@/components/ModuleHeader";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { QueryError } from "@/components/QueryError";
import { LAYA_AGENT_NO_CHAT } from "../../supabase/functions/_shared/laya";

const AGENT_ICONS: Record<AgentType, typeof Bot> = {
  sales: Target, buyer: ShoppingBag, compliance: ShieldCheck, support: Headphones, billing: DollarSign, laya: Bot,
};
const AGENT_COLORS: Record<AgentType, string> = {
  sales: "text-info", buyer: "text-success", compliance: "text-warning-emphasis", support: "text-primary", billing: "text-destructive", laya: "text-primary",
};

type ChatMessage = { role: "user" | "assistant"; content: string };

export default function AgentsApp() {
  const { tenant } = useAuth();
  const queryClient = useQueryClient();
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [tab, setTab] = useState("chat");
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (tenant?.id) {
      ensureDefaultAgents(tenant.id);
    }
  }, [tenant?.id]);

  const { data: agents = [], isLoading } = useQuery({ queryKey: ["agents"], queryFn: getAgents, enabled: !!tenant });
  const { data: allActions = [] } = useQuery({ queryKey: ["agent_actions_all"], queryFn: () => getAllAgentActions(50), enabled: !!tenant, refetchInterval: 10000 });

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) || agents[0];

  const { data: agentActions = [] } = useQuery({ queryKey: ["agent_actions", selectedAgent?.id], queryFn: () => getAgentActions(selectedAgent!.id), enabled: !!selectedAgent, refetchInterval: 10000 });
  const { data: agentPlans = [] } = useQuery({ queryKey: ["agent_plans", selectedAgent?.id], queryFn: () => getAgentPlans(selectedAgent!.id), enabled: !!selectedAgent, refetchInterval: 15000 });
  const { data: agentMessages = [] } = useQuery({ queryKey: ["agent_messages", selectedAgent?.id], queryFn: () => getAgentMessages(selectedAgent!.id), enabled: !!selectedAgent, refetchInterval: 10000 });
  const { data: agentMemory = [] } = useQuery({ queryKey: ["agent_memory", selectedAgent?.id], queryFn: () => getAgentMemory(selectedAgent!.id), enabled: !!selectedAgent, refetchInterval: 30000 });
  const { data: agentScores = [] } = useQuery({ queryKey: ["agent_scores", selectedAgent?.id], queryFn: () => getAgentScores(selectedAgent!.id), enabled: !!selectedAgent, refetchInterval: 15000 });
  const { data: agentUsage = [] } = useQuery({ queryKey: ["agent_usage", selectedAgent?.id], queryFn: () => getAgentUsage(selectedAgent!.id), enabled: !!selectedAgent, refetchInterval: 15000 });
  const { data: usageSummary = [] } = useQuery({ queryKey: ["usage_summary"], queryFn: getUsageSummary, enabled: !!tenant, refetchInterval: 30000 });
  const { data: pendingApprovals = [] } = useQuery({ queryKey: ["agent_approvals_pending"], queryFn: getPendingApprovals, enabled: !!tenant, refetchInterval: 10000 });
  const { data: allApprovals = [] } = useQuery({ queryKey: ["agent_approvals_all"], queryFn: getAllApprovals, enabled: !!tenant, refetchInterval: 15000 });
  const { data: dlqEvents = [] } = useQuery({ queryKey: ["dlq_events"], queryFn: () => getDeadLetterEvents(50), enabled: !!tenant, refetchInterval: 15000 });
  const { data: billingStatus, error: billingError, refetch: refetchBilling, isFetching: billingFetching } = useQuery({ queryKey: ["billing_status"], queryFn: getBillingStatus, enabled: !!tenant, refetchInterval: 30000, meta: { errorInline: true } });
  const { data: systemAlerts = [] } = useQuery({ queryKey: ["system_alerts"], queryFn: () => getSystemAlerts(30), enabled: !!tenant, refetchInterval: 15000 });
  const { data: billingSnapshots = [] } = useQuery({ queryKey: ["billing_snapshots"], queryFn: () => getBillingSnapshots(10), enabled: !!tenant, refetchInterval: 60000 });

  useEffect(() => { if (agents.length > 0 && !selectedAgentId) setSelectedAgentId(agents[0].id); }, [agents, selectedAgentId]);

  // Health check and monthly snapshot run through caller-scoped server wrappers
  // (evaluate_my_system_health / generate_my_billing_snapshot) — the underlying functions are
  // service-role only, which is why these used to fail silently.
  const runHealthCheck = useMutation({
    mutationFn: evaluateHealth,
    onSuccess: (r: { alerts_created?: number } | null) => {
      queryClient.invalidateQueries({ queryKey: ["system_alerts"] });
      const n = Number(r?.alerts_created ?? 0);
      toast.success(n > 0 ? `Health check raised ${n} alert${n === 1 ? "" : "s"}` : "Health check complete — no new alerts");
    },
    onError: (e: Error) => toast.error(`Health check failed: ${e.message}`),
  });
  const lockLastMonth = useMutation({
    mutationFn: () => {
      const now = new Date();
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      return generateBillingSnapshot(start.toISOString(), end.toISOString());
    },
    onSuccess: (r: { total_amount?: number } | null) => {
      queryClient.invalidateQueries({ queryKey: ["billing_snapshots"] });
      toast.success(`Last month's usage locked: $${Number(r?.total_amount ?? 0).toFixed(2)}`);
    },
    onError: (e: Error) => toast.error(`Snapshot not created: ${e.message}`),
  });
  const [confirmLock, setConfirmLock] = useState(false);

  const toggleStatus = useMutation({
    mutationFn: async (agent: Agent) => updateAgentStatus(agent.id, agent.status === "active" ? "paused" : "active"),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["agents"] }); toast.success("Agent status updated"); },
  });

  const approvalMutation = useMutation({
    mutationFn: async ({ id, status, notes, agentType, note }: { id: string; status: "approved" | "rejected"; notes?: string; agentType?: string; note?: string }) => {
      await reviewApproval(id, status, notes);
      // Learning signal: a human approving/rejecting an agent's proposed action is the verdict on
      // that agent's judgement. Records to agent_<type> — the same flow agent-engine reads for hints.
      await recordAiFeedback(`agent_${agentType || "support"}`, status === "approved" ? "approved" : "rejected", {
        notes: status === "rejected" ? (note || undefined) : undefined,
        refId: id,
      });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["agent_approvals_pending"] }); queryClient.invalidateQueries({ queryKey: ["agent_approvals_all"] }); toast.success("Approval reviewed"); },
  });

  // DLQ retries are now handled server-side only via the dlq-processor cron job
  // Client can only view DLQ events, not trigger retries

  const resolveAlertMutation = useMutation({
    mutationFn: async (alertId: string) => resolveAlert(alertId),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["system_alerts"] }); toast.success("Alert resolved"); },
  });

  const resumeAgentMutation = useMutation({
    mutationFn: async (agentId: string) => resumeAgent(agentId),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["agents"] }); toast.success("Agent resumed"); },
  });

  const sendChat = useCallback(async () => {
    // The Laya agent runs no LLM — never send its name to agent-engine's chat (it would refuse anyway).
    if (!chatInput.trim() || !selectedAgent || isStreaming || !agentHasChat(selectedAgent.type)) return;
    const userMsg: ChatMessage = { role: "user", content: chatInput.trim() };
    const newMessages = [...chatMessages, userMsg];
    setChatMessages(newMessages); setChatInput(""); setIsStreaming(true);
    let assistantSoFar = "";
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) throw new Error("Your session has expired — please sign in again to use agents.");
      const resp = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/agent-engine`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: selectedAgent.type, mode: "chat", messages: newMessages }),
      });
      if (!resp.ok || !resp.body) {
        if (resp.status === 429) toast.error("Rate limited — try again shortly");
        else if (resp.status === 402) toast.error("AI credits exhausted");
        else toast.error("Agent unavailable");
        setIsStreaming(false); return;
      }
      const reader = resp.body.getReader(); const decoder = new TextDecoder(); let buf = "";
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf("\n")) !== -1) {
          let line = buf.slice(0, idx); buf = buf.slice(idx + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (!line.startsWith("data: ")) continue;
          const json = line.slice(6).trim();
          if (json === "[DONE]") break;
          try {
            const parsed = JSON.parse(json);
            const content = parsed.choices?.[0]?.delta?.content;
            if (content) {
              assistantSoFar += content;
              setChatMessages((prev) => {
                const last = prev[prev.length - 1];
                if (last?.role === "assistant") return prev.map((m, i) => i === prev.length - 1 ? { ...m, content: assistantSoFar } : m);
                return [...prev, { role: "assistant", content: assistantSoFar }];
              });
            }
          } catch { buf = line + "\n" + buf; break; }
        }
      }
    } catch { toast.error("Failed to reach agent"); } finally { setIsStreaming(false); }
  }, [chatInput, chatMessages, selectedAgent, isStreaming]);

  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [chatMessages]);
  useEffect(() => { setChatMessages([]); }, [selectedAgentId]);

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const activeCount = agents.filter((a) => a.status === "active").length;
  const totalCost = usageSummary.reduce((sum, s) => sum + s.total_cost, 0);

  // Aggregate scores by metric for selected agent
  const scoresByMetric: Record<string, { total: number; count: number }> = {};
  for (const s of agentScores) {
    if (!scoresByMetric[s.metric]) scoresByMetric[s.metric] = { total: 0, count: 0 };
    scoresByMetric[s.metric].total += s.value;
    scoresByMetric[s.metric].count += 1;
  }

  const selectedUsageSummary = usageSummary.find(u => u.agent_id === selectedAgent?.id);

  return (
    <div className="space-y-6">
      <ModuleHeader
        icon={Bot}
        title="AI Agent Orchestrator"
        description={`${activeCount} active • ${allActions.length} actions • ${pendingApprovals.length} pending approvals • $${totalCost.toFixed(2)} usage`}
      />

      {/* Billing Status Banner */}
      {billingStatus && billingStatus.usage_percent >= 80 && (
        <Card className={billingStatus.status === "blocked" ? "border-destructive bg-destructive/5" : "border-warning bg-warning/15"}>
          <CardContent className="py-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CreditCard className={`h-4 w-4 ${billingStatus.status === "blocked" ? "text-destructive" : "text-warning-emphasis"}`} />
              <span className="text-sm font-medium">
                {billingStatus.status === "blocked" ? "Billing limit reached — agents paused" : `Usage at ${billingStatus.usage_percent}% of monthly limit`}
              </span>
            </div>
            <span className="text-xs text-muted-foreground">${billingStatus.current_usage.toFixed(2)} / ${billingStatus.monthly_limit.toFixed(2)}</span>
          </CardContent>
        </Card>
      )}

      {/* Agent Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        {agents.map((agent) => {
          const Icon = AGENT_ICONS[agent.type as AgentType] || Bot;
          const color = AGENT_COLORS[agent.type as AgentType] || "text-primary";
          const isSelected = agent.id === selectedAgent?.id;
          const agentUsageSummary = usageSummary.find(u => u.agent_id === agent.id);
          const isPaused = (agent as any).is_paused;
          const errorRate = (agent as any).error_rate || 0;
          return (
            <Card key={agent.id} className={`cursor-pointer transition-all hover:shadow-md ${isSelected ? "ring-2 ring-primary" : ""} ${isPaused ? "border-destructive/50" : ""}`} onClick={() => setSelectedAgentId(agent.id)}>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="h-9 w-9 rounded-lg bg-muted flex items-center justify-center"><Icon className={`h-5 w-5 ${color}`} /></div>
                    <div>
                      <CardTitle className="text-sm">{agent.name}</CardTitle>
                      <CardDescription className="text-[10px] capitalize">{agent.type}</CardDescription>
                    </div>
                  </div>
                  {isPaused ? (
                    <Badge variant="destructive" className="text-[10px]"><Skull className="h-3 w-3 mr-1" /> Tripped</Badge>
                  ) : (
                    <Badge variant={agent.status === "active" ? "default" : "secondary"} className="text-[10px]">
                      {agent.status === "active" ? <><Activity className="h-3 w-3 mr-1" /> Active</> : <><Pause className="h-3 w-3 mr-1" /> Paused</>}
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="pt-0">
                {isPaused && (
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[10px] text-destructive">Error rate: {(errorRate * 100).toFixed(0)}%</span>
                    <Button variant="outline" size="sm" className="h-5 text-[10px] px-2" onClick={(e) => { e.stopPropagation(); resumeAgentMutation.mutate(agent.id); }}><RefreshCw className="h-3 w-3 mr-1" /> Resume</Button>
                  </div>
                )}
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{agentUsageSummary ? `$${agentUsageSummary.total_cost.toFixed(2)}` : "$0.00"}</span>
                  <Button variant="ghost" size="sm" className="h-6 text-[10px] px-2" onClick={(e) => { e.stopPropagation(); toggleStatus.mutate(agent); }} disabled={toggleStatus.isPending}>
                    {agent.status === "active" ? <><Pause className="h-3 w-3 mr-1" /> Pause</> : <><Play className="h-3 w-3 mr-1" /> Activate</>}
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {selectedAgent && (
        // No Chat tab for an agent without one (the Laya agent): it would have shown the Support agent's
        // LLM answers under Laya's name (review fix, PR #58).
        <Tabs value={!agentHasChat(selectedAgent.type) && tab === "chat" ? "approvals" : tab} onValueChange={setTab} className="space-y-4">
          {!agentHasChat(selectedAgent.type) && <p className="text-xs text-muted-foreground">{LAYA_AGENT_NO_CHAT}</p>}
          <TabsList className="flex-wrap">
            {agentHasChat(selectedAgent.type) && <TabsTrigger value="chat"><MessageSquare className="h-4 w-4 mr-1" /> Chat</TabsTrigger>}
            <TabsTrigger value="activity"><Activity className="h-4 w-4 mr-1" /> Activity</TabsTrigger>
            <TabsTrigger value="plans"><ListChecks className="h-4 w-4 mr-1" /> Plans</TabsTrigger>
            <TabsTrigger value="approvals">
              <Shield className="h-4 w-4 mr-1" /> Approvals
              {pendingApprovals.length > 0 && <Badge variant="destructive" className="ml-1 text-[10px] h-4 px-1">{pendingApprovals.length}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="comms"><Mail className="h-4 w-4 mr-1" /> Comms</TabsTrigger>
            <TabsTrigger value="memory"><Brain className="h-4 w-4 mr-1" /> Memory</TabsTrigger>
            <TabsTrigger value="performance"><TrendingUp className="h-4 w-4 mr-1" /> Performance</TabsTrigger>
            <TabsTrigger value="usage"><BarChart3 className="h-4 w-4 mr-1" /> Usage</TabsTrigger>
            <TabsTrigger value="decisions"><Zap className="h-4 w-4 mr-1" /> Decisions</TabsTrigger>
            <TabsTrigger value="dlq">
              <Skull className="h-4 w-4 mr-1" /> DLQ
              {dlqEvents.filter(e => e.status === "pending" || e.status === "retrying").length > 0 && <Badge variant="destructive" className="ml-1 text-[10px] h-4 px-1">{dlqEvents.filter(e => e.status === "pending" || e.status === "retrying").length}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="billing"><CreditCard className="h-4 w-4 mr-1" /> Billing</TabsTrigger>
            <TabsTrigger value="alerts">
              <AlertTriangle className="h-4 w-4 mr-1" /> Alerts
              {systemAlerts.filter(a => !a.resolved).length > 0 && <Badge variant="destructive" className="ml-1 text-[10px] h-4 px-1">{systemAlerts.filter(a => !a.resolved).length}</Badge>}
            </TabsTrigger>
          </TabsList>

          {/* Chat */}
          {agentHasChat(selectedAgent.type) && <TabsContent value="chat">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">Chat with {selectedAgent.name} <Badge variant="outline" className="text-[10px] capitalize">{selectedAgent.type}</Badge></CardTitle>
              </CardHeader>
              <CardContent>
                <ScrollArea className="h-[400px] pr-4 mb-4">
                  {chatMessages.length === 0 && <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm"><Bot className="h-10 w-10 mb-2 opacity-30" /><p>Start a conversation with the {selectedAgent.name}</p></div>}
                  {chatMessages.map((msg, i) => (
                    <div key={i} className={`mb-3 flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                      <div className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${msg.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted"}`}>
                        {msg.role === "assistant" ? <div className="prose prose-sm dark:prose-invert max-w-none"><ReactMarkdown>{msg.content}</ReactMarkdown></div> : msg.content}
                      </div>
                    </div>
                  ))}
                  <div ref={chatEndRef} />
                </ScrollArea>
                <div className="flex gap-2">
                  <Input placeholder={`Ask the ${selectedAgent.name}...`} value={chatInput} onChange={(e) => setChatInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && sendChat()} disabled={isStreaming} />
                  <Button onClick={sendChat} disabled={isStreaming || !chatInput.trim()}>{isStreaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>}

          {/* Activity */}
          <TabsContent value="activity">
            <Card>
              <CardHeader><CardTitle className="text-base">Activity Feed</CardTitle></CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {agentActions.length === 0 ? <div className="text-center text-muted-foreground text-sm py-8">No actions recorded yet.</div> : (
                    <div className="space-y-3">
                      {agentActions.map((action) => (
                        <div key={action.id} className="flex items-start gap-3 p-3 rounded-lg border">
                          <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center shrink-0">
                            {action.status === "completed" ? <CheckCircle2 className="h-4 w-4 text-success" /> : action.status === "failed" ? <AlertTriangle className="h-4 w-4 text-destructive" /> : <Clock className="h-4 w-4 text-muted-foreground" />}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2"><span className="text-sm font-medium">{action.action_type}</span><Badge variant="outline" className="text-[10px]">{action.status}</Badge></div>
                            {action.entity_type && <p className="text-xs text-muted-foreground mt-0.5">{action.entity_type} {action.entity_id && `→ ${action.entity_id.slice(0, 8)}...`}</p>}
                            {(action.payload as any)?.reason && <p className="text-xs text-muted-foreground mt-1">{(action.payload as any).reason}</p>}
                            <p className="text-[10px] text-muted-foreground mt-1">{new Date(action.created_at).toLocaleString()}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Plans */}
          <TabsContent value="plans">
            <Card>
              <CardHeader><CardTitle className="text-base">Agent Plans</CardTitle><CardDescription>Structured goals with step-by-step execution</CardDescription></CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {agentPlans.length === 0 ? <div className="text-center text-muted-foreground text-sm py-8">No plans yet. Plans are generated during orchestration.</div> : (
                    <div className="space-y-4">
                      {agentPlans.map((plan) => (
                        <div key={plan.id} className="p-4 rounded-lg border space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2"><ListChecks className="h-4 w-4 text-primary" /><span className="font-medium text-sm">{plan.goal}</span></div>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] text-muted-foreground">Step {plan.current_step}/{(plan.steps as any[])?.length || 0}</span>
                              <Badge variant={plan.status === "completed" ? "default" : plan.status === "active" ? "secondary" : plan.status === "failed" ? "destructive" : "outline"} className="text-[10px]">{plan.status}</Badge>
                            </div>
                          </div>
                          {plan.progress > 0 && <div className="w-full bg-muted rounded-full h-1.5"><div className="bg-primary h-1.5 rounded-full transition-all" style={{ width: `${plan.progress}%` }} /></div>}
                          <div className="space-y-1.5">
                            {(plan.steps as any[])?.map((step: any, idx: number) => (
                              <div key={step.id || idx} className="flex items-center gap-2 text-xs">
                                {idx < plan.current_step ? <CheckCircle2 className="h-3 w-3 text-success shrink-0" /> :
                                 idx === plan.current_step && plan.status === "active" ? <Loader2 className="h-3 w-3 animate-spin text-primary shrink-0" /> :
                                 <div className="h-3 w-3 rounded-full border border-muted-foreground/30 shrink-0" />}
                                <span className={idx < plan.current_step ? "text-muted-foreground line-through" : ""}>{step.description}</span>
                              </div>
                            ))}
                          </div>
                          <p className="text-[10px] text-muted-foreground">{new Date(plan.created_at).toLocaleString()}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Approvals */}
          <TabsContent value="approvals">
            <Card>
              <CardHeader><CardTitle className="text-base">Approval Queue</CardTitle><CardDescription>Human-in-the-loop for high-risk actions</CardDescription></CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {allApprovals.length === 0 ? <div className="text-center text-muted-foreground text-sm py-8">No approvals requested yet.</div> : (
                    <div className="space-y-3">
                      {allApprovals.map((approval) => {
                        const agentRow = agents.find(a => a.id === approval.agent_id);
                        const agentName = agentRow?.name || "Unknown";
                        const agentType = (agentRow as { type?: string } | undefined)?.type;
                        return (
                          <div key={approval.id} className="p-4 rounded-lg border space-y-2">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2">
                                <Shield className="h-4 w-4 text-primary" /><span className="font-medium text-sm">{approval.action_type}</span>
                                <Badge variant={approval.risk_level === "critical" ? "destructive" : approval.risk_level === "high" ? "default" : "secondary"} className="text-[10px]">{approval.risk_level}</Badge>
                              </div>
                              <Badge variant={approval.status === "approved" ? "default" : approval.status === "rejected" ? "destructive" : "outline"} className="text-[10px]">{approval.status}</Badge>
                            </div>
                            <p className="text-xs text-muted-foreground">{approval.action_description}</p>
                            <p className="text-[10px] text-muted-foreground">Agent: {agentName} • {new Date(approval.created_at).toLocaleString()}</p>
                            {approval.status === "pending" && (
                              <div className="flex gap-2 pt-1">
                                <Button size="sm" className="h-7 text-xs" onClick={() => approvalMutation.mutate({ id: approval.id, status: "approved", agentType })} disabled={approvalMutation.isPending}><CheckCircle2 className="h-3 w-3 mr-1" /> Approve</Button>
                                <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => approvalMutation.mutate({ id: approval.id, status: "rejected", agentType, note: `Rejected action: ${approval.action_type} — ${approval.action_description ?? ""}`.trim() })} disabled={approvalMutation.isPending}><AlertTriangle className="h-3 w-3 mr-1" /> Reject</Button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Communication */}
          <TabsContent value="comms">
            <Card>
              <CardHeader><CardTitle className="text-base">Agent Communication</CardTitle><CardDescription>Inter-agent messages and handoffs</CardDescription></CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {agentMessages.length === 0 ? <div className="text-center text-muted-foreground text-sm py-8">No inter-agent messages yet.</div> : (
                    <div className="space-y-3">
                      {agentMessages.map((msg) => {
                        const fromAgent = agents.find(a => a.id === msg.from_agent_id);
                        const toAgent = agents.find(a => a.id === msg.to_agent_id);
                        const isIncoming = msg.to_agent_id === selectedAgent?.id;
                        return (
                          <div key={msg.id} className={`p-3 rounded-lg border ${isIncoming ? "border-l-4 border-l-primary" : ""}`}>
                            <div className="flex items-center gap-2 mb-1">
                              <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                              <span className="text-xs font-medium">{fromAgent?.name || "Unknown"} → {toAgent?.name || "Unknown"}</span>
                              <Badge variant="outline" className="text-[10px]">{msg.message_type}</Badge>
                            </div>
                            {msg.subject && <p className="text-sm font-medium">{msg.subject}</p>}
                            <p className="text-[10px] text-muted-foreground mt-1">{new Date(msg.created_at).toLocaleString()}</p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Memory */}
          <TabsContent value="memory">
            <Card>
              <CardHeader><CardTitle className="text-base">Agent Memory</CardTitle><CardDescription>Persistent patterns, insights, and outcomes</CardDescription></CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {agentMemory.length === 0 ? <div className="text-center text-muted-foreground text-sm py-8">No memories stored yet.</div> : (
                    <div className="space-y-3">
                      {agentMemory.map((mem) => (
                        <div key={mem.id} className="p-3 rounded-lg border">
                          <div className="flex items-center gap-2 mb-1">
                            <Brain className="h-3.5 w-3.5 text-primary" />
                            <Badge variant="outline" className="text-[10px] capitalize">{mem.memory_type}</Badge>
                            {mem.category && <Badge variant="secondary" className="text-[10px]">{mem.category}</Badge>}
                            <span className="text-[10px] text-muted-foreground ml-auto">confidence: {Math.round(mem.confidence * 100)}% • used {mem.usage_count}x</span>
                          </div>
                          <p className="text-sm">{mem.content}</p>
                          <p className="text-[10px] text-muted-foreground mt-1">{new Date(mem.created_at).toLocaleString()}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Performance */}
          <TabsContent value="performance">
            <Card>
              <CardHeader><CardTitle className="text-base">Performance Dashboard</CardTitle><CardDescription>Agent scoring metrics and intelligence tracking</CardDescription></CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                  {Object.entries(scoresByMetric).slice(0, 8).map(([metric, data]) => (
                    <div key={metric} className="p-3 rounded-lg border text-center">
                      <p className="text-[10px] text-muted-foreground capitalize">{metric.replace(/[_:]/g, " ")}</p>
                      <p className="text-2xl font-bold text-primary">{data.total}</p>
                      <p className="text-[10px] text-muted-foreground">{data.count} measurements</p>
                    </div>
                  ))}
                </div>
                {Object.keys(scoresByMetric).length === 0 && <div className="text-center text-muted-foreground text-sm py-8">No scores recorded yet. Scores are generated from agent actions.</div>}

                {/* Agent Ranking */}
                {usageSummary.length > 0 && (
                  <div className="mt-4">
                    <h3 className="text-sm font-medium mb-3">Agent Rankings</h3>
                    <div className="space-y-2">
                      {usageSummary.sort((a, b) => b.action_count - a.action_count).map((summary, idx) => {
                        const agent = agents.find(a => a.id === summary.agent_id);
                        if (!agent) return null;
                        const Icon = AGENT_ICONS[agent.type as AgentType] || Bot;
                        return (
                          <div key={summary.agent_id} className="flex items-center gap-3 p-2 rounded-lg border">
                            <span className="text-sm font-bold text-muted-foreground w-6">#{idx + 1}</span>
                            <Icon className={`h-4 w-4 ${AGENT_COLORS[agent.type as AgentType]}`} />
                            <span className="text-sm font-medium flex-1">{agent.name}</span>
                            <span className="text-xs text-muted-foreground">{summary.action_count} actions</span>
                            <Badge variant="outline" className="text-[10px]">${summary.total_cost.toFixed(2)}</Badge>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Usage / Billing */}
          <TabsContent value="usage">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Usage & Billing</CardTitle>
                <CardDescription>Per-action cost tracking and monetisation insights</CardDescription>
              </CardHeader>
              <CardContent>
                {/* Summary Cards */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                  <div className="p-3 rounded-lg border text-center">
                    <p className="text-[10px] text-muted-foreground">Total Usage</p>
                    <p className="text-2xl font-bold text-primary">${totalCost.toFixed(2)}</p>
                  </div>
                  <div className="p-3 rounded-lg border text-center">
                    <p className="text-[10px] text-muted-foreground">Total Actions</p>
                    <p className="text-2xl font-bold">{usageSummary.reduce((s, u) => s + u.action_count, 0)}</p>
                  </div>
                  <div className="p-3 rounded-lg border text-center">
                    <p className="text-[10px] text-muted-foreground">Agent Cost</p>
                    <p className="text-2xl font-bold">${(selectedUsageSummary?.total_cost || 0).toFixed(2)}</p>
                  </div>
                  <div className="p-3 rounded-lg border text-center">
                    <p className="text-[10px] text-muted-foreground">Agent Actions</p>
                    <p className="text-2xl font-bold">{selectedUsageSummary?.action_count || 0}</p>
                  </div>
                </div>

                {/* Recent Usage Logs */}
                <h3 className="text-sm font-medium mb-3">Recent Usage ({selectedAgent.name})</h3>
                <ScrollArea className="h-[350px]">
                  {agentUsage.length === 0 ? <div className="text-center text-muted-foreground text-sm py-8">No usage logged yet.</div> : (
                    <div className="space-y-2">
                      {agentUsage.map((log) => (
                        <div key={log.id} className="flex items-center justify-between p-2 rounded-lg border text-sm">
                          <div className="flex items-center gap-2">
                            <DollarSign className="h-3.5 w-3.5 text-muted-foreground" />
                            <span>{log.action_type}</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <Badge variant="outline" className="text-[10px]">${Number(log.cost).toFixed(3)}</Badge>
                            <span className="text-[10px] text-muted-foreground">{new Date(log.created_at).toLocaleString()}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Decisions */}
          <TabsContent value="decisions">
            <Card>
              <CardHeader><CardTitle className="text-base">Decision Log</CardTitle></CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {agentActions.length === 0 ? <div className="text-center text-muted-foreground text-sm py-8">No decisions logged.</div> : (
                    <div className="space-y-2">
                      {agentActions.map((action) => {
                        const payload = action.payload as any;
                        return (
                          <div key={action.id} className="p-3 rounded-lg border text-sm">
                            <div className="flex items-center justify-between mb-1">
                              <div className="flex items-center gap-2"><Zap className="h-3.5 w-3.5 text-primary" /><span className="font-medium">{action.action_type}</span></div>
                              {payload?.priority && <Badge variant={payload.priority === "critical" ? "destructive" : payload.priority === "high" ? "default" : "secondary"} className="text-[10px]">{payload.priority}</Badge>}
                            </div>
                            {payload?.reason && <p className="text-xs text-muted-foreground">{payload.reason}</p>}
                            <div className="flex items-center gap-2 mt-1 text-[10px] text-muted-foreground">
                              <Clock className="h-3 w-3" />{new Date(action.created_at).toLocaleString()}
                              {action.entity_type && <><ArrowRight className="h-3 w-3" />{action.entity_type}</>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Dead Letter Queue */}
          <TabsContent value="dlq">
            <Card>
              <CardHeader><CardTitle className="text-base">Dead Letter Queue</CardTitle><CardDescription>Failed events captured for retry — no data is ever lost</CardDescription></CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {dlqEvents.length === 0 ? <div className="text-center text-muted-foreground text-sm py-8">No failed events. System is healthy.</div> : (
                    <div className="space-y-3">
                      {dlqEvents.map((ev) => (
                        <div key={ev.id} className={`p-3 rounded-lg border ${ev.status === "failed" ? "border-destructive/50" : ev.status === "resolved" ? "border-success/15" : ""}`}>
                          <div className="flex items-center justify-between mb-1">
                            <div className="flex items-center gap-2">
                              <Skull className="h-3.5 w-3.5 text-destructive" />
                              <span className="text-sm font-medium">{ev.event_name || "unknown"}</span>
                              <Badge variant={ev.status === "resolved" ? "default" : ev.status === "failed" ? "destructive" : "secondary"} className="text-[10px]">{ev.status}</Badge>
                            </div>
                            <span className="text-[10px] text-muted-foreground">Retry {ev.retry_count}/{ev.max_retries}</span>
                          </div>
                          <p className="text-xs text-destructive/80 truncate">{ev.error}</p>
                          <div className="flex items-center justify-between mt-2">
                            <span className="text-[10px] text-muted-foreground">{new Date(ev.created_at).toLocaleString()}</span>
                            <Badge variant="outline" className="text-[10px]">
                              {ev.status === "failed" ? "Exhausted" : "Auto-retry scheduled"}
                            </Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Billing */}
          <TabsContent value="billing">
            <Card>
              <CardHeader><CardTitle className="text-base">Billing & Limits</CardTitle><CardDescription>Usage-based billing with hard limits</CardDescription></CardHeader>
              <CardContent>
                <ConfirmActionDialog
                  open={confirmLock}
                  onOpenChange={setConfirmLock}
                  title="Lock last month's AI usage?"
                  description={<p>This records last calendar month's agent usage as a locked billing snapshot. A locked snapshot cannot be regenerated or changed.</p>}
                  confirmLabel="Lock snapshot"
                  onConfirm={() => { setConfirmLock(false); lockLastMonth.mutate(); }}
                />
                {billingError ? (
                  <QueryError what="billing status" error={billingError} onRetry={() => void refetchBilling()} retrying={billingFetching} />
                ) : billingStatus ? (
                  <div className="space-y-6">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                      <div className="p-3 rounded-lg border text-center">
                        <p className="text-[10px] text-muted-foreground">Plan</p>
                        <p className="text-lg font-bold capitalize text-primary">{billingStatus.plan}</p>
                      </div>
                      <div className="p-3 rounded-lg border text-center">
                        <p className="text-[10px] text-muted-foreground">Usage</p>
                        <p className="text-lg font-bold">${billingStatus.current_usage.toFixed(2)}</p>
                      </div>
                      <div className="p-3 rounded-lg border text-center">
                        <p className="text-[10px] text-muted-foreground">Limit</p>
                        <p className="text-lg font-bold">${billingStatus.monthly_limit.toFixed(2)}</p>
                      </div>
                      <div className="p-3 rounded-lg border text-center">
                        <p className="text-[10px] text-muted-foreground">Status</p>
                        <Badge variant={billingStatus.status === "blocked" ? "destructive" : billingStatus.status === "warning" ? "secondary" : "default"} className="mt-1">{billingStatus.status}</Badge>
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span>Usage: {billingStatus.usage_percent.toFixed(1)}%</span>
                        <span>${billingStatus.current_usage.toFixed(2)} / ${billingStatus.monthly_limit.toFixed(2)}</span>
                      </div>
                      <div className="w-full bg-muted rounded-full h-3">
                        <div className={`h-3 rounded-full transition-all ${billingStatus.usage_percent >= 100 ? "bg-destructive" : billingStatus.usage_percent >= 80 ? "bg-warning" : "bg-primary"}`} style={{ width: `${Math.min(billingStatus.usage_percent, 100)}%` }} />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center text-muted-foreground text-sm py-8">Loading billing status...</div>
                )}
                <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                  <p className="text-xs text-muted-foreground">
                    {billingSnapshots.length > 0 ? `${billingSnapshots.length} locked snapshot${billingSnapshots.length === 1 ? "" : "s"}` : "No locked snapshots yet."}
                  </p>
                  <Button size="sm" variant="outline" disabled={lockLastMonth.isPending} onClick={() => setConfirmLock(true)}>
                    {lockLastMonth.isPending ? "Locking…" : "Lock last month's usage"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* System Alerts */}
          <TabsContent value="alerts">
            <Card>
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div><CardTitle className="text-base">System Alerts</CardTitle><CardDescription>Automated health alerts — failure rate, DLQ overflow, cost spikes</CardDescription></div>
                <Button size="sm" variant="outline" disabled={runHealthCheck.isPending} onClick={() => runHealthCheck.mutate()}>
                  {runHealthCheck.isPending ? "Checking…" : "Run health check"}
                </Button>
              </CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {systemAlerts.length === 0 ? (
                    <div className="text-center text-muted-foreground text-sm py-8">No alerts recorded. Use "Run health check" to evaluate now.</div>
                  ) : (
                    <div className="space-y-3">
                      {systemAlerts.map((alert: SystemAlert) => (
                        <div key={alert.id} className={`flex items-start gap-3 p-3 rounded-lg border ${alert.resolved ? "opacity-50" : alert.severity === "critical" ? "border-destructive" : "border-warning"}`}>
                          <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center shrink-0">
                            <AlertTriangle className={`h-4 w-4 ${alert.severity === "critical" ? "text-destructive" : "text-warning-emphasis"}`} />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1">
                              <Badge variant={alert.severity === "critical" ? "destructive" : "secondary"} className="text-[10px]">{alert.severity}</Badge>
                              <Badge variant="outline" className="text-[10px]">{alert.alert_type}</Badge>
                              {alert.resolved && <Badge variant="outline" className="text-[10px]">Resolved</Badge>}
                            </div>
                            <p className="text-sm">{alert.message}</p>
                            <p className="text-[10px] text-muted-foreground mt-1">{new Date(alert.created_at).toLocaleString()}</p>
                          </div>
                          {!alert.resolved && (
                            <Button variant="outline" size="sm" className="text-[10px] h-6 px-2" onClick={() => resolveAlertMutation.mutate(alert.id)}>
                              <CheckCircle2 className="h-3 w-3 mr-1" /> Resolve
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
