import { useState, useRef, useCallback } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { toast } from "sonner";
import {
  Target, Bot, Users, TrendingUp, Send, Loader2, Sparkles,
  ArrowRight, Phone, Mail, BarChart3, Zap,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { executeModuleAction } from "@/lib/module-action";

type Msg = { role: "user" | "assistant"; content: string };

const CHAT_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/sales-agent`;

export default function SalesAgent() {
  const { user, tenantId } = useAuth();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("dashboard");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Fetch leads
  const { data: leads = [] } = useQuery({
    queryKey: ["sales-agent-leads", tenantId],
    queryFn: async () => {
      const { data } = await supabase
        .from("crm_contacts")
        .select("id, name, email, company, phone, lead_status, lead_score, lead_source, created_at")
        .eq("tenant_id", tenantId!)
        .is("deleted_at", null)
        .order("lead_score", { ascending: false })
        .limit(100);
      return (data || []) as any[];
    },
    enabled: !!tenantId,
  });

  // Fetch deals for pipeline
  const { data: deals = [] } = useQuery({
    queryKey: ["sales-agent-deals", tenantId],
    queryFn: async () => {
      const { data } = await supabase
        .from("crm_deals")
        .select("id, title, value, stage, created_at, partner_id")
        .eq("tenant_id", tenantId!)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(50);
      return (data || []) as any[];
    },
    enabled: !!tenantId,
  });

  // AI Qualify mutation
  const qualifyMutation = useMutation({
    mutationFn: async (lead: any) => {
      return executeModuleAction("sales-agent", "qualify_lead", "crm_contact", async () => {
        const { data, error } = await supabase.functions.invoke("sales-agent", {
          body: { action: "qualify_lead", data: lead },
        });
        return data;
      }, { tenantId, userId: user?.id, entityId: lead.id });
    },
    onSuccess: (data, lead) => {
      const q = data?.qualification;
      if (q?.status) {
        supabase
          .from("crm_contacts")
          .update({
            lead_status: q.status as any,
            lead_score: q.score || 0,
          } as any)
          .eq("id", lead.id)
          .then(() => queryClient.invalidateQueries({ queryKey: ["sales-agent-leads"] }));
      }
      toast.success(`Lead qualified: ${q?.status} (score: ${q?.score})`);
    },
    onError: () => toast.error("Qualification failed"),
  });

  // Streaming chat
  const sendMessage = useCallback(async () => {
    if (!input.trim() || isStreaming) return;
    const userMsg: Msg = { role: "user", content: input.trim() };
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setIsStreaming(true);

    let assistantSoFar = "";

    try {
      const session = await supabase.auth.getSession();
      const token = session.data.session?.access_token;

      const resp = await fetch(CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({ messages: [...messages, userMsg] }),
      });

      if (!resp.ok || !resp.body) {
        if (resp.status === 429) toast.error("Rate limited — try again shortly");
        else if (resp.status === 402) toast.error("AI credits exhausted");
        else toast.error("AI error");
        setIsStreaming(false);
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let idx;
        while ((idx = buffer.indexOf("\n")) !== -1) {
          let line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (!line.startsWith("data: ")) continue;
          const jsonStr = line.slice(6).trim();
          if (jsonStr === "[DONE]") break;
          try {
            const parsed = JSON.parse(jsonStr);
            const content = parsed.choices?.[0]?.delta?.content;
            if (content) {
              assistantSoFar += content;
              setMessages((prev) => {
                const last = prev[prev.length - 1];
                if (last?.role === "assistant") {
                  return prev.map((m, i) =>
                    i === prev.length - 1 ? { ...m, content: assistantSoFar } : m
                  );
                }
                return [...prev, { role: "assistant", content: assistantSoFar }];
              });
            }
          } catch {
            buffer = line + "\n" + buffer;
            break;
          }
        }
      }
    } catch (e) {
      console.error("Chat error:", e);
      toast.error("Failed to connect to AI agent");
    } finally {
      setIsStreaming(false);
    }
  }, [input, messages, isStreaming]);

  const stages = ["new", "qualified", "proposal", "negotiation", "won"];
  const pipelineByStage = stages.map((s) => ({
    stage: s,
    deals: deals.filter((d: any) => d.stage === s),
    total: deals.filter((d: any) => d.stage === s).reduce((sum: number, d: any) => sum + (d.value || 0), 0),
  }));

  const leadsByStatus = {
    new: leads.filter((l: any) => !l.lead_status || l.lead_status === "new").length,
    qualified: leads.filter((l: any) => l.lead_status === "qualified").length,
    high_intent: leads.filter((l: any) => l.lead_status === "high_intent").length,
    converted: leads.filter((l: any) => l.lead_status === "converted").length,
  };

  const statusColors: Record<string, string> = {
    new: "bg-muted text-muted-foreground",
    qualified: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
    high_intent: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
    converted: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  };

  return (
    <>
      <Helmet>
        <title>Sales & Buyer Agent | ProtectorCare</title>
      </Helmet>
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Target className="h-8 w-8 text-primary" />
          <div>
            <h1 className="text-2xl font-bold">Sales & Buyer Agent</h1>
            <p className="text-muted-foreground">AI-powered lead qualification, pipeline automation & buyer assistance</p>
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList>
            <TabsTrigger value="dashboard"><BarChart3 className="h-4 w-4 mr-1" />Dashboard</TabsTrigger>
            <TabsTrigger value="leads"><Users className="h-4 w-4 mr-1" />Leads</TabsTrigger>
            <TabsTrigger value="pipeline"><TrendingUp className="h-4 w-4 mr-1" />Pipeline</TabsTrigger>
            <TabsTrigger value="chat"><Bot className="h-4 w-4 mr-1" />AI Chat</TabsTrigger>
          </TabsList>

          {/* Dashboard */}
          <TabsContent value="dashboard">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Total Leads</CardTitle></CardHeader>
                <CardContent><div className="text-2xl font-bold">{leads.length}</div></CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Qualified</CardTitle></CardHeader>
                <CardContent><div className="text-2xl font-bold text-primary">{leadsByStatus.qualified}</div></CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">High Intent</CardTitle></CardHeader>
                <CardContent><div className="text-2xl font-bold text-accent-foreground">{leadsByStatus.high_intent}</div></CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Pipeline Value</CardTitle></CardHeader>
                <CardContent><div className="text-2xl font-bold text-primary">${deals.reduce((s: number, d: any) => s + (d.value || 0), 0).toLocaleString()}</div></CardContent>
              </Card>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
              <Card>
                <CardHeader><CardTitle className="text-lg">Lead Status Distribution</CardTitle></CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    {Object.entries(leadsByStatus).map(([status, count]) => (
                      <div key={status} className="flex items-center justify-between">
                        <Badge className={statusColors[status]}>{status.replace("_", " ")}</Badge>
                        <span className="font-medium">{count}</span>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle className="text-lg">Top Leads by Score</CardTitle></CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    {leads.length === 0 ? (
                      <p className="text-sm text-muted-foreground py-4 text-center">No leads yet</p>
                    ) : leads.slice(0, 5).map((lead: any) => (
                      <div key={lead.id} className="flex items-center justify-between text-sm">
                        <span className="truncate">{lead.name}</span>
                        <Badge variant="outline">{lead.lead_score || 0}</Badge>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* Leads */}
          <TabsContent value="leads">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Users className="h-5 w-5" />
                  Leads ({leads.length})
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  <div className="space-y-2">
                    {leads.map((lead: any) => (
                      <div key={lead.id} className="flex items-center gap-3 p-3 rounded-lg border hover:bg-muted/50">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{lead.name}</span>
                            <Badge className={statusColors[lead.lead_status || "new"]} variant="outline">
                              {(lead.lead_status || "new").replace("_", " ")}
                            </Badge>
                            <Badge variant="secondary">Score: {lead.lead_score || 0}</Badge>
                          </div>
                          <div className="flex items-center gap-3 text-xs text-muted-foreground mt-1">
                            {lead.company && <span>{lead.company}</span>}
                            {lead.email && <span className="flex items-center gap-1"><Mail className="h-3 w-3" />{lead.email}</span>}
                            {lead.phone && <span className="flex items-center gap-1"><Phone className="h-3 w-3" />{lead.phone}</span>}
                            {lead.lead_source && <span>Source: {lead.lead_source}</span>}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => qualifyMutation.mutate(lead)}
                          disabled={qualifyMutation.isPending}
                        >
                          <Sparkles className="h-3 w-3 mr-1" />
                          Qualify
                        </Button>
                      </div>
                    ))}
                    {leads.length === 0 && (
                      <p className="text-sm text-muted-foreground text-center py-8">
                        No leads yet. Leads arrive automatically from inbound automations (live chat, email/SMS/social campaigns, surveys).
                      </p>
                    )}
                  </div>
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Pipeline */}
          <TabsContent value="pipeline">
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
              {pipelineByStage.map(({ stage, deals: stageDeals, total }) => (
                <Card key={stage}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm capitalize flex items-center justify-between">
                      {stage}
                      <Badge variant="secondary">{stageDeals.length}</Badge>
                    </CardTitle>
                    <p className="text-xs text-muted-foreground">${total.toLocaleString()}</p>
                  </CardHeader>
                  <CardContent>
                    <ScrollArea className="h-[300px]">
                      <div className="space-y-2">
                        {stageDeals.map((deal: any) => (
                          <div key={deal.id} className="p-2 rounded border text-sm">
                            <p className="font-medium truncate">{deal.title}</p>
                            <p className="text-xs text-muted-foreground">${(deal.value || 0).toLocaleString()}</p>
                          </div>
                        ))}
                        {stageDeals.length === 0 && (
                          <p className="text-xs text-muted-foreground text-center py-4">Empty</p>
                        )}
                      </div>
                    </ScrollArea>
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>

          {/* AI Chat */}
          <TabsContent value="chat">
            <Card className="h-[600px] flex flex-col">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2">
                  <Bot className="h-5 w-5" />
                  Sales Agent Chat
                </CardTitle>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col overflow-hidden">
                <ScrollArea className="flex-1 mb-3" ref={scrollRef}>
                  <div className="space-y-4 p-1">
                    {messages.length === 0 && (
                      <div className="text-center py-12 text-muted-foreground">
                        <Bot className="h-12 w-12 mx-auto mb-3 opacity-50" />
                        <p className="text-sm">Ask me about leads, pipeline, or service recommendations.</p>
                        <div className="flex flex-wrap gap-2 justify-center mt-4">
                          {["Summarize my pipeline", "Which leads should I prioritize?", "Recommend services for aged care clients"].map((s) => (
                            <Button key={s} variant="outline" size="sm" onClick={() => { setInput(s); }}>
                              {s}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                    {messages.map((msg, i) => (
                      <div
                        key={i}
                        className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                      >
                        <div
                          className={`max-w-[80%] rounded-lg px-4 py-2 ${
                            msg.role === "user"
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted"
                          }`}
                        >
                          {msg.role === "assistant" ? (
                            <div className="prose prose-sm dark:prose-invert max-w-none">
                              <ReactMarkdown>{msg.content}</ReactMarkdown>
                            </div>
                          ) : (
                            <p className="text-sm">{msg.content}</p>
                          )}
                        </div>
                      </div>
                    ))}
                    {isStreaming && messages[messages.length - 1]?.role !== "assistant" && (
                      <div className="flex justify-start">
                        <div className="bg-muted rounded-lg px-4 py-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                        </div>
                      </div>
                    )}
                  </div>
                </ScrollArea>
                <div className="flex gap-2">
                  <Input
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && sendMessage()}
                    placeholder="Ask about leads, pipeline, or services..."
                    disabled={isStreaming}
                  />
                  <Button onClick={sendMessage} disabled={isStreaming || !input.trim()}>
                    {isStreaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </>
  );
}
