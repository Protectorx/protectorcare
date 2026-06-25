import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sendCommunication } from "@/lib/communication-service";
import { toast } from "@/hooks/use-toast";
import { Loader2, Send } from "lucide-react";

const TEMPLATES = [
  { value: "none", label: "No Template (Plain Text)" },
  { value: "invoice-notification", label: "Invoice Notification" },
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

  const handleSend = async () => {
    if (!to || !subject) {
      toast({ title: "Missing fields", description: "Email and subject are required", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      await sendCommunication({
        toAddress: to,
        subject,
        bodyPreview: body,
        templateName: template !== "none" ? template : undefined,
        entityType,
        entityId,
        triggeredBy: "manual",
      });
      toast({ title: "Email sent", description: `Message sent to ${to}` });
      onOpenChange(false);
      setTo(defaultTo || ""); setSubject(""); setBody(""); setTemplate("none");
      onSent?.();
    } catch (err) {
      toast({ title: "Send failed", description: String(err), variant: "destructive" });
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
          {entityType && (
            <p className="text-xs text-muted-foreground">
              Linked to: <span className="font-medium">{entityType}</span>
              {entityId && <span> #{entityId.slice(0, 8)}</span>}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSend} disabled={sending}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Send className="h-4 w-4 mr-2" />}
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
