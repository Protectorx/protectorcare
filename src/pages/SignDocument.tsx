import { useState, useEffect, useRef, useCallback } from "react";
import { useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Loader2, PenLine, CheckCircle2, XCircle, ShieldCheck } from "lucide-react";
import { renderPdfPages, type UsignFieldType } from "@/lib/usign";

interface Field { id: string; field_type: UsignFieldType; page: number; pos_x: number; pos_y: number; width: number; height: number; required: boolean; }
interface Session { envelope: { id: string; title: string; doc_type: string }; recipient: { name: string; email: string; auth_method: string }; document_url: string | null; fields: Field[]; }

function SignaturePad({ open, onClose, onAdopt }: { open: boolean; onClose: () => void; onAdopt: (dataUrl: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);

  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    drawing.current = true;
    const ctx = canvasRef.current!.getContext("2d")!;
    const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = canvasRef.current!.getContext("2d")!;
    const p = pos(e); ctx.lineWidth = 2.5; ctx.lineCap = "round"; ctx.strokeStyle = "#0f172a";
    ctx.lineTo(p.x, p.y); ctx.stroke(); dirty.current = true;
  };
  const end = () => { drawing.current = false; };
  const clear = () => { const c = canvasRef.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); dirty.current = false; };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Draw your signature</DialogTitle></DialogHeader>
        <div className="border rounded-md bg-white">
          <canvas ref={canvasRef} width={460} height={180} className="w-full touch-none cursor-crosshair"
            onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerLeave={end} />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={clear}>Clear</Button>
          <Button onClick={() => { if (!dirty.current) { toast.error("Please draw your signature"); return; } onAdopt(canvasRef.current!.toDataURL("image/png")); }}>
            Adopt &amp; sign
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function SignDocument() {
  const { token } = useParams<{ token: string }>();
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState<{ canvas: HTMLCanvasElement; width: number; height: number }[]>([]);
  const [signature, setSignature] = useState<string | null>(null);
  const [padOpen, setPadOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<"signed" | "declined" | null>(null);
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);

  const loadSession = useCallback(async (accessCode?: string) => {
    setLoading(true); setError(null);
    const { data, error: fnErr } = await supabase.functions.invoke("usign-public/session", { body: { token, access_code: accessCode } });
    setLoading(false);
    if (fnErr) { setError("Could not load this document."); return; }
    if (data?.needs_code) { setNeedsCode(true); return; }
    if (data?.error) { setError(errorMessage(data.error)); return; }
    setNeedsCode(false);
    setSession(data as Session);
  }, [token]);

  useEffect(() => { loadSession(); }, [loadSession]);

  // Render the PDF once we have the document URL.
  useEffect(() => {
    (async () => {
      if (!session?.document_url) return;
      try {
        const buf = await (await fetch(session.document_url)).arrayBuffer();
        setPages(await renderPdfPages(buf));
      } catch { setError("Could not render the document."); }
    })();
  }, [session?.document_url]);

  useEffect(() => {
    pages.forEach((p, i) => {
      const c = pageRefs.current[i];
      if (c && !c.querySelector("canvas")) { p.canvas.className = "block w-full h-auto"; c.appendChild(p.canvas); }
    });
  }, [pages]);

  const buildFieldValue = (f: Field): string => {
    if (f.field_type === "signature" || f.field_type === "initial") return signature ?? "";
    if (f.field_type === "date") return values[f.id] || new Date().toISOString().slice(0, 10);
    if (f.field_type === "checkbox") return values[f.id] === "true" ? "true" : "";
    return values[f.id] ?? "";
  };

  const canSubmit = (): boolean => {
    if (!consent || !session) return false;
    for (const f of session.fields) {
      if (!f.required) continue;
      if ((f.field_type === "signature" || f.field_type === "initial") && !signature) return false;
      if (!String(buildFieldValue(f)).trim()) return false;
    }
    return true;
  };

  const submit = async () => {
    if (!session) return;
    setSubmitting(true);
    const fields = session.fields.map((f) => ({ id: f.id, value: buildFieldValue(f) }));
    const { data, error: fnErr } = await supabase.functions.invoke("usign-public/sign", {
      body: { token, access_code: code || undefined, consent, fields },
    });
    setSubmitting(false);
    if (fnErr || data?.error) { toast.error(errorMessage(data?.error) || "Could not submit."); return; }
    setOutcome("signed");
  };

  const decline = async () => {
    const reason = window.prompt("Reason for declining (optional):") ?? "";
    setSubmitting(true);
    await supabase.functions.invoke("usign-public/decline", { body: { token, access_code: code || undefined, reason } });
    setSubmitting(false);
    setOutcome("declined");
  };

  // ── Render states ──
  if (loading) return <Centered><Loader2 className="h-6 w-6 animate-spin" /></Centered>;
  if (outcome === "signed") return <Centered><div className="text-center"><CheckCircle2 className="h-12 w-12 text-success mx-auto mb-3" /><h1 className="text-xl font-semibold">Signed — thank you</h1><p className="text-muted-foreground text-sm mt-1">A completion certificate will be issued once all parties have signed.</p></div></Centered>;
  if (outcome === "declined") return <Centered><div className="text-center"><XCircle className="h-12 w-12 text-destructive mx-auto mb-3" /><h1 className="text-xl font-semibold">You declined to sign</h1><p className="text-muted-foreground text-sm mt-1">The sender has been notified.</p></div></Centered>;
  if (error) return <Centered><div className="text-center"><XCircle className="h-10 w-10 text-destructive mx-auto mb-3" /><p>{error}</p></div></Centered>;

  if (needsCode) return (
    <Centered>
      <Card className="w-full max-w-sm"><CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5" /> Access code</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">Enter the access code provided to you.</p>
          <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="6-digit code" inputMode="numeric" />
          <Button className="w-full" onClick={() => loadSession(code)} disabled={!code}>Continue</Button>
        </CardContent>
      </Card>
    </Centered>
  );

  if (!session) return <Centered><p>Not found.</p></Centered>;

  const recipientColor = "bg-info";
  return (
    <div className="min-h-screen bg-muted/30">
      <header className="sticky top-0 z-10 bg-background border-b px-4 py-3 flex items-center gap-3">
        <PenLine className="h-5 w-5 text-primary" />
        <div className="min-w-0"><p className="font-medium truncate">{session.envelope.title}</p><p className="text-xs text-muted-foreground">Signing as {session.recipient.name}</p></div>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" onClick={decline} disabled={submitting}>Decline</Button>
          <Button size="sm" onClick={submit} disabled={!canSubmit() || submitting}>{submitting && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Finish signing</Button>
        </div>
      </header>

      <div className="max-w-4xl mx-auto p-4 grid grid-cols-1 lg:grid-cols-4 gap-4">
        <Card className="lg:col-span-1 h-fit lg:sticky lg:top-20"><CardContent className="pt-4 space-y-3">
          <div>
            <Label className="text-xs">Your signature</Label>
            {signature ? (
              <div className="border rounded-md p-2 bg-white"><img src={signature} alt="signature" className="h-12 mx-auto" /><Button variant="ghost" size="sm" className="w-full mt-1" onClick={() => setPadOpen(true)}>Redraw</Button></div>
            ) : (
              <Button variant="outline" className="w-full mt-1" onClick={() => setPadOpen(true)}><PenLine className="h-4 w-4 mr-1" /> Adopt signature</Button>
            )}
          </div>
          {session.fields.filter((f) => f.field_type === "text").map((f) => (
            <div key={f.id}><Label className="text-xs">Text field{f.required ? " *" : ""}</Label><Input className="h-8" value={values[f.id] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.id]: e.target.value }))} /></div>
          ))}
          {session.fields.filter((f) => f.field_type === "checkbox").map((f) => (
            <label key={f.id} className="flex items-center gap-2 text-sm"><Checkbox checked={values[f.id] === "true"} onCheckedChange={(c) => setValues((v) => ({ ...v, [f.id]: c ? "true" : "" }))} /> Checkbox{f.required ? " *" : ""}</label>
          ))}
          <label className="flex items-start gap-2 text-xs border-t pt-3">
            <Checkbox checked={consent} onCheckedChange={(c) => setConsent(!!c)} />
            <span>I agree to sign this document electronically and that my electronic signature is legally binding (Electronic Transactions Act 1999).</span>
          </label>
        </CardContent></Card>

        <div className="lg:col-span-3 space-y-4">
          {pages.map((p, i) => (
            <div key={i} className="relative border shadow-sm mx-auto bg-white" style={{ maxWidth: p.width }}>
              <div ref={(el) => { pageRefs.current[i] = el; }} />
              <div className="absolute inset-0">
                {session.fields.filter((f) => f.page === i + 1).map((f) => {
                  const filled = (f.field_type === "signature" || f.field_type === "initial") ? !!signature
                    : f.field_type === "date" ? true
                    : f.field_type === "checkbox" ? values[f.id] === "true"
                    : !!(values[f.id] ?? "").trim();
                  return (
                    <div key={f.id}
                      className={`absolute border-2 rounded-sm flex items-center justify-center text-[10px] ${filled ? "border-success bg-success/15" : `${recipientColor} border-dashed bg-info/15`}`}
                      style={{ left: `${f.pos_x * 100}%`, top: `${f.pos_y * 100}%`, width: `${f.width * 100}%`, height: `${f.height * 100}%` }}>
                      {(f.field_type === "signature" || f.field_type === "initial") && signature
                        ? <img src={signature} alt="sig" className="max-h-full max-w-full" />
                        : f.field_type === "date" ? new Date().toISOString().slice(0, 10)
                        : <span className="px-1">{f.field_type}</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <SignaturePad open={padOpen} onClose={() => setPadOpen(false)} onAdopt={(d) => { setSignature(d); setPadOpen(false); }} />
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen flex items-center justify-center p-4 bg-muted/30">{children}</div>;
}

function errorMessage(code?: string): string {
  const m: Record<string, string> = {
    invalid_token: "This signing link is invalid.",
    expired: "This signing link has expired.",
    not_your_turn: "It's not your turn to sign yet — you'll be emailed when it is.",
    already_signed: "You've already signed this document.",
    declined: "This document was declined.",
    bad_code: "Incorrect access code.",
    locked: "Too many attempts. Please try again later.",
    consent_required: "Please agree to sign electronically.",
  };
  return code ? (m[code] ?? "Something went wrong.") : "Something went wrong.";
}
