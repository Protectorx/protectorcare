import { useState, useEffect, useCallback } from "react";
import { Helmet } from "react-helmet-async";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SendEmailDialog } from "@/components/communications/SendEmailDialog";
import { commStatusLabel, fetchCommunications } from "@/lib/communication-service";
import { QueryError } from "@/components/QueryError";
import { Mail, Send, ArrowUpRight, ArrowDownLeft, Search, Inbox, SendHorizonal, RefreshCw, Bot, Bell, Filter } from "lucide-react";
import { format } from "date-fns";
import { ModuleHeader } from "@/components/ModuleHeader";

const STATUS_COLORS: Record<string, string> = {
  sent: "bg-success/15 text-success",
  delivered: "bg-info/15 text-info",
  queued: "bg-warning/15 text-warning-emphasis",
  failed: "bg-destructive/15 text-destructive",
  received: "bg-primary/15 text-primary",
  read: "bg-success/15 text-success",
};

const TRIGGER_ICONS: Record<string, React.ReactNode> = {
  manual: <Send className="h-3 w-3" />,
  workflow: <RefreshCw className="h-3 w-3" />,
  agent: <Bot className="h-3 w-3" />,
  automation: <RefreshCw className="h-3 w-3" />,
  system: <Bell className="h-3 w-3" />,
};

export default function Communications() {
  const [tab, setTab] = useState("all");
  const [comms, setComms] = useState<any[]>([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sendOpen, setSendOpen] = useState(false);
  const [page, setPage] = useState(0);
  const limit = 30;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const direction = tab === "inbox" ? "inbound" : tab === "sent" ? "outbound" : undefined;
      const { data, count: total } = await fetchCommunications({
        direction,
        status: statusFilter !== "all" ? statusFilter : undefined,
        search: search || undefined,
        limit,
        offset: page * limit,
      });
      setComms(data);
      setCount(total);
      setLoadError(null);
    } catch (e) {
      setLoadError(e);
    } finally {
      setLoading(false);
    }
  }, [tab, search, statusFilter, page]);

  useEffect(() => { load(); }, [load]);

  const stats = {
    total: count,
    sent: comms.filter((c) => c.status === "sent" || c.status === "delivered").length,
    queued: comms.filter((c) => c.status === "queued").length,
    failed: comms.filter((c) => c.status === "failed").length,
  };

  return (
    <>
      <Helmet><title>Communications | ERP</title></Helmet>
      <div className="space-y-4">
        <ModuleHeader
          moduleId="communications"
          title="Communications"
          description="Email, notifications & messages linked to your entities"
          actions={
            <Button onClick={() => setSendOpen(true)}>
              <Mail className="h-4 w-4 mr-2" /> Compose
            </Button>
          }
        />

        {/* Stats */}
        <div className="grid grid-cols-4 gap-3">
          {[
            { label: "Total", value: stats.total, color: "text-foreground" },
            { label: "Sent", value: stats.sent, color: "text-success" },
            { label: "Queued", value: stats.queued, color: "text-warning-emphasis" },
            { label: "Failed", value: stats.failed, color: "text-destructive" },
          ].map((s) => (
            <Card key={s.label}>
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground">{s.label}</p>
                <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Tabs & Filters */}
        <Tabs value={tab} onValueChange={(v) => { setTab(v); setPage(0); }}>
          <div className="flex items-center gap-3 flex-wrap">
            <TabsList>
              <TabsTrigger value="all" className="gap-1"><Mail className="h-3.5 w-3.5" /> All</TabsTrigger>
              <TabsTrigger value="inbox" className="gap-1"><Inbox className="h-3.5 w-3.5" /> Inbox</TabsTrigger>
              <TabsTrigger value="sent" className="gap-1"><SendHorizonal className="h-3.5 w-3.5" /> Sent</TabsTrigger>
            </TabsList>
            <div className="flex items-center gap-2 flex-1">
              <div className="relative flex-1 max-w-sm">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search emails..."
                  className="pl-8"
                  value={search}
                  onChange={(e) => { setSearch(e.target.value); setPage(0); }}
                />
              </div>
              <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(0); }}>
                <SelectTrigger className="w-32">
                  <Filter className="h-3.5 w-3.5 mr-1" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Status</SelectItem>
                  <SelectItem value="sent">Sent</SelectItem>
                  <SelectItem value="queued">Queued</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                  <SelectItem value="received">Received</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <TabsContent value={tab} className="mt-3">
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8"></TableHead>
                    <TableHead>Contact</TableHead>
                    <TableHead>Subject</TableHead>
                    <TableHead>Entity</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loadError ? (
                    <TableRow><TableCell colSpan={7}><QueryError what="communications" error={loadError} onRetry={() => void load()} retrying={loading} /></TableCell></TableRow>
                  ) : loading ? (
                    <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>
                  ) : comms.length === 0 ? (
                    <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No communications found</TableCell></TableRow>
                  ) : comms.map((comm) => (
                    <TableRow key={comm.id}>
                      <TableCell>
                        {comm.direction === "outbound" ? (
                          <ArrowUpRight className="h-4 w-4 text-info" />
                        ) : comm.direction === "inbound" ? (
                          <ArrowDownLeft className="h-4 w-4 text-success" />
                        ) : (
                          <Bell className="h-4 w-4 text-muted-foreground" />
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {comm.direction === "outbound" ? comm.to_address : comm.from_address}
                      </TableCell>
                      <TableCell>
                        <span className="text-sm font-medium">{comm.subject || "(no subject)"}</span>
                        {comm.body_preview && (
                          <p className="text-xs text-muted-foreground line-clamp-1">{comm.body_preview}</p>
                        )}
                      </TableCell>
                      <TableCell>
                        {comm.entity_type ? (
                          <Badge variant="outline" className="text-xs">
                            {comm.entity_type}
                          </Badge>
                        ) : "—"}
                      </TableCell>
                      <TableCell>
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          {TRIGGER_ICONS[comm.triggered_by]}
                          {comm.triggered_by}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={STATUS_COLORS[comm.status] || ""} title={commStatusLabel(comm).detail ?? undefined}>
                          {commStatusLabel(comm).label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {format(new Date(comm.created_at), "MMM d, h:mm a")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {/* Pagination */}
              {count > limit && (
                <div className="flex items-center justify-between px-4 py-2 border-t">
                  <span className="text-xs text-muted-foreground">
                    {page * limit + 1}–{Math.min((page + 1) * limit, count)} of {count}
                  </span>
                  <div className="flex gap-1">
                    <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Prev</Button>
                    <Button size="sm" variant="outline" disabled={(page + 1) * limit >= count} onClick={() => setPage(page + 1)}>Next</Button>
                  </div>
                </div>
              )}
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <SendEmailDialog open={sendOpen} onOpenChange={setSendOpen} onSent={load} />
    </>
  );
}
