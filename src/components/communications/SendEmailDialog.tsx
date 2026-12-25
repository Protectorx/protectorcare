import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sendCommunication } from "@/lib/communication-service";
import { toast } from "@/hooks/use-toast";
import { AlertTriangle, Loader2, Send } from "lucide-react";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { preferenceLabel, preferenceWarning } from "@/lib/contact-preference";

// "none" sends the typed message as a plain staff email (server template `staff-message`). The
// invoice notification needs invoice details this dialog does not collect, so it is sent by the
// invoice automation, not from here.
const TEMPLATES = [
  { value: "none", label: "Plain message" },
];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entityType?: string;
  entityId?: string;
  defaultTo?: string;
  defaultSubject?: string;
  onSent?: () => void;
}

export function SendEmailDialog({ open, onOpenChange, entityType, entityId, defaultTo, defaultSubject, onSent }: Props) {
  const [to, setTo] = useState(defaultTo || "");
  const [subject, setSubject] = useState(defaultSubject || "");
  const [body, setBody] = useState("");
  const [template, setTemplate] = useState("none");
  const [sending, setSending] = useState(false);
  const { tenantId } = useAuth();

  // A message linked to a client honours the client's contact preference; the email service refuses it too.
  const linkedClient = useQuery({
    queryKey: ["client-contact-preference", entityId],
    enabled: open && entityType === "client" && !!entityId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("clients")
        .select("name, contact_channel_preference, contact_preference_note").eq("id", entityId).maybeSingle();
      if (error) throw new Error(error.message);
      return data as { name: string | null; contact_channel_preference: string | null; contact_preference_note: string | null } | null;
    },
  });
  // Not linked to a client (Communications > Compose): the address itself may be a client's who asked not to be
  // emailed. Asked before sending (Q25), as the email service asks again when it is queued.
  const address = to.trim().toLowerCase();
  const addressClient = useQuery({
    queryKey: ["address-contact-preference", tenantId, address],
    enabled: open && !!tenantId && !(entityType === "client" && entityId) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address),
    queryFn: async () => {
      const { data, error } = await dbRpc<string | null>("client_contact_withheld", { _tenant_id: tenantId, _channel: "email", _address: address });
      if (error) throw new Error(error.message);
      return data ?? null;
    },
    staleTime: 30_000,
  });
  const linked = entityType === "client" && !!entityId;
  const pref = linked ? linkedClient.data?.contact_channel_preference ?? null : addressClient.data ?? null;
  const prefWarning = linked
    ? preferenceWarning(pref, "email", linkedClient.data?.name)
    : preferenceWarning(pref, "email", "The client at this address");

  const handleSend = async () => {
    if (!to || !subject || (template === "none" && !body.trim())) {
      toast({ title: "Missing fields", description: "Email, subject and message are required", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      const result = await sendCommunication({
        toAddress: to,
        subject,
        bodyPreview: body,
        templateName: template !== "none" ? template : undefined,
        entityType,
        entityId,
        triggeredBy: "manual",
      });
      // Say what actually happened — "queued" is not "sent", and a message that cannot leave the
      // queue (email not configured) or was refused is reported as such.
      if (result.outcome === "failed") {
        toast({ title: "Email not sent", description: result.message, variant: "destructive" });
        onSent?.(); // the attempt is logged as "not sent" on the timeline
        return;
      }
      toast({
        title: result.outcome === "not_configured" ? "Queued — not delivered" : result.outcome === "already_sent" ? "Already sent" : "Email queued",
        description: `${result.message} Recipient: ${to}.`,
        variant: result.outcome === "not_configured" ? "destructive" : undefined,
      });
      onOpenChange(false);
      setTo(defaultTo || ""); setSubject(""); setBody(""); setTemplate("none");
      onSent?.();
    } catch (err) {
      toast({ title: "Email not sent", description: err instanceof Error ? err.message : String(err), variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Send className="h-5 w-5" /> Send Email
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>To</Label>
            <Input placeholder="recipient@example.com" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div>
            <Label>Subject</Label>
            <Input placeholder="Email subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div>
            <Label>Template</Label>
            <Select value={template} onValueChange={setTemplate}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {TEMPLATES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Message</Label>
            <Textarea placeholder="Email body..." value={body} onChange={(e) => setBody(e.target.value)} rows={5} />
          </div>
          {pref && (
            <div role={prefWarning ? "alert" : undefined}
              className={prefWarning ? "flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-sm" : "text-xs text-muted-foreground"}>
              {prefWarning && <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-destructive" />}
              <span>
                {prefWarning ?? `Prefers: ${preferenceLabel(pref)}.`}
                {linked && linkedClient.data?.contact_preference_note && <> ({linkedClient.data.contact_preference_note})</>}
              </span>
            </div>
          )}
          {entityType && (
            <p className="text-xs text-muted-foreground">
              Linked to: <span className="font-medium">{entityType}</span>
              {entityId && <span> #{entityId.slice(0, 8)}</span>}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSend} disabled={sending || !!prefWarning}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Send className="h-4 w-4 mr-2" />}
            Queue email
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
