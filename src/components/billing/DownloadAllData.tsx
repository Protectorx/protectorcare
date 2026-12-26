import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Tier2StepUp } from "@/components/admin/Tier2StepUp";
import { useAuth } from "@/contexts/AuthContext";
import { exportAllData, exportAllFiles, saveBlob, type ExportClient, type ExportProgress } from "@/lib/tenant-export";
import { orgToday } from "@/lib/org-date";

/** The export goes through the signed-in administrator's session: the server decides what may be read. */
export const exportClient: ExportClient = {
  rpc: (fn, args) => dbUntyped.rpc(fn, args),
  download: async (bucket, name) => {
    const { data, error } = await supabase.storage.from(bucket).download(name);
    return error ? null : data;
  },
};

/** Today in the organisation's time zone, for the file names. */
const stamp = () => orgToday();

/** The server's refusal, in words (the export needs a session verified with a second factor). */
export function exportErrorText(message: string): string {
  if (message.startsWith("mfa_step_up_required")) return "Verify your second factor first (Verify with MFA), then download again.";
  if (message.startsWith("mfa_enrolment_required")) return "Set up two-factor sign-in first (Settings → Security), then download again.";
  if (message.startsWith("organisation_closed")) return "The read-only period has ended, so the records can no longer be downloaded.";
  if (message.startsWith("not_authorised")) return "Only your organisation's administrators can download all of its data.";
  return message;
}

/**
 * "Download all your data" and "Download your files" (SEC6): everything the organisation holds, for its
 * administrators, also in the 30-day read-only window after its subscription ends. It decrypts NDIS numbers and
 * bank and super details (a tax file number stays masked), so it needs a session verified with a second factor (aal2): the server refuses
 * without one, and this offers to verify or to set MFA up.
 */
export function DownloadAllData({ size = "sm", variant = "outline" }: { size?: ButtonProps["size"]; variant?: ButtonProps["variant"] }) {
  const { aal } = useAuth();
  const verified = aal?.current === "aal2";
  const [busy, setBusy] = useState<"data" | "files" | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);

  const runData = async () => {
    setBusy("data");
    try {
      const { blob, tables, rows } = await exportAllData(exportClient, setProgress);
      saveBlob(blob, `protectorcare-data-${stamp()}.zip`);
      toast.success(`Downloaded ${rows.toLocaleString("en-AU")} records from ${tables} tables`);
    } catch (e) {
      toast.error("The download did not finish", { description: exportErrorText(e instanceof Error ? e.message : String(e)) });
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const runFiles = async () => {
    setBusy("files");
    try {
      const { parts, files, failed } = await exportAllFiles(exportClient, (blob, part) => saveBlob(blob, `protectorcare-files-${stamp()}-part${part}.zip`), setProgress);
      if (parts === 0) toast.info("Your organisation has no stored files");
      else if (failed > 0) toast.warning(`Downloaded ${files} files in ${parts} part(s); ${failed} could not be read`, { description: "They are listed in not-downloaded.csv." });
      else toast.success(`Downloaded ${files} files in ${parts} part(s)`);
    } catch (e) {
      toast.error("The download did not finish", { description: exportErrorText(e instanceof Error ? e.message : String(e)) });
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const label = (step: "data" | "files", idle: string) =>
    busy === step && progress ? `${idle} (${progress.done}/${progress.total})` : idle;

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="download-all-data">
      <Tier2StepUp action="Downloading all your organisation's data" />
      <Button size={size} variant={variant} onClick={runData} disabled={busy !== null || !verified}>
        {busy === "data" ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Download className="h-4 w-4 mr-1" />}
        {label("data", "Download all your data")}
      </Button>
      <Button size={size} variant={variant} onClick={runFiles} disabled={busy !== null || !verified}>
        {busy === "files" ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Download className="h-4 w-4 mr-1" />}
        {label("files", "Download your files")}
      </Button>
    </div>
  );
}
