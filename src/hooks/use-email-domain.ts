import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import type { ResolvedSender } from "@/lib/email-domain";

export interface TenantEmailDomainRow {
  id: string;
  tenant_id: string;
  domain: string;
  mail_from_domain: string;
  from_name: string | null;
  from_local_part: string;
  reply_to: string | null;
  configuration_set: string | null;
  dkim_tokens: string[];
  dkim_status: string;
  mail_from_status: string;
  verified_for_sending: boolean;
  status: "pending" | "verified" | "failed" | "removed";
  setup_error: string | null;
  last_checked_at: string | null;
  verified_at: string | null;
  paused_at: string | null;
  paused_auto: boolean | null;
  paused_reason: string | null;
  resumed_at: string | null;
  resume_note: string | null;
  created_at: string;
  /** True once SES has verified the domain for this tenant; a verified domain never expires. */
  ever_verified?: boolean;
  /** An unverified claim is removed automatically at this time (null once verified). */
  claim_expires_at?: string | null;
  expiry_warned_at?: string | null;
}

export interface EmailStats {
  window_days: number;
  sent: number;
  hard_bounces: number;
  complaints: number;
  bounce_rate: number | null;
  complaint_rate: number | null;
  min_sends: number;
  bounce_rate_threshold: number;
  complaint_rate_threshold: number;
  over_threshold: boolean;
}

export interface TenantEmailDomainState {
  domain: TenantEmailDomainRow | null;
  tenant_name: string | null;
  sender_transactional: ResolvedSender;
  sender_crm: ResolvedSender;
  held_count: number;
  stats: EmailStats;
  /** What the reputation guard judges: the same window, counted only since the last review / resume. */
  guard_stats?: EmailStats;
  /** Set when a resume falls inside the window (the guard counts from then). */
  guard_since?: string | null;
  /** Only the tenant's own company admins may add (or re-add) a domain — never a platform admin. */
  can_claim?: boolean;
  history: Array<{ domain: string; created_at: string; removed_at: string; status_at_removal: string; expired_at?: string | null }>;
}

export interface EmailDomainConfig {
  ses_configured: boolean;
  region: string;
  feedback_configured: boolean;
}

export interface PlatformDomainRow {
  domain_id: string;
  tenant_id: string;
  tenant_name: string;
  domain: string;
  status: string;
  dkim_status: string;
  mail_from_status: string;
  last_checked_at: string | null;
  paused_at: string | null;
  paused_auto: boolean | null;
  paused_reason: string | null;
  sent_7d: number;
  hard_bounces_7d: number;
  complaints_7d: number;
  bounce_rate: number | null;
  complaint_rate: number | null;
  held_count: number;
  created_at: string;
  /** Unverified claims only: when the claim is removed automatically. */
  claim_expires_at?: string | null;
}

/** Server error text → plain words. Unknown messages pass through unchanged. */
export function emailDomainError(msg: string | null | undefined): string {
  const m = String(msg ?? "").trim();
  if (!m) return "Something went wrong — try again.";
  if (/not_authorised: only a company admin of this organisation/.test(m)) return "Only a company admin of this organisation can add an email domain.";
  if (/not_authorised/.test(m)) return "Only a company admin can manage the email domain.";
  if (/no_domain/.test(m)) return "Add an email domain first.";
  if (/note_required/.test(m)) return "Record what was reviewed before resuming.";
  if (/reason_required/.test(m)) return "Give a reason for pausing.";
  if (/domain_previously_verified/.test(m)) return m.replace(/^[a-z_]+: /, "");
  if (/nothing_to_release/.test(m)) return "There is no removed, previously verified record of that domain to release.";
  if (/domain_active/.test(m)) return m.replace(/^[a-z_]+: /, "");
  if (/not_paused/.test(m)) return "That domain is not paused.";
  if (/not_pausable/.test(m)) return "That domain is already paused or no longer active.";
  return m.replace(/^[a-z_]+: /, "");
}

async function invokeDomainFn<T>(body: Record<string, unknown>, fallback: string): Promise<T> {
  const { data, error } = await supabase.functions.invoke("tenant-email-domain", { body });
  if (error || (data as { error?: string } | null)?.error) {
    throw new Error(await edgeFunctionMessage(error, data, fallback));
  }
  return data as T;
}

/**
 * Is outbound email set up for the platform (Amazon SES credentials present; the same check the email
 * queue makes before it sends anything)? Company/platform admins and campaign senders (managers) may ask.
 */
export function useEmailDomainConfig(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["email-domain-config"],
    queryFn: () => invokeDomainFn<EmailDomainConfig>({ action: "config" }, "Could not check the email configuration"),
    staleTime: 60_000,
    enabled: opts.enabled ?? true,
  });
}

export function useTenantEmailDomain() {
  return useQuery({
    queryKey: ["tenant-email-domain"],
    queryFn: async () => {
      const { data, error } = await dbRpc<TenantEmailDomainState>("get_tenant_email_domain");
      if (error) throw new Error(emailDomainError(error.message));
      if (!data) throw new Error("The email domain could not be loaded.");
      return data;
    },
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["tenant-email-domain"] });
    qc.invalidateQueries({ queryKey: ["platform-email-domains"] });
  };
}

export function useAddEmailDomain() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { domain: string; from_name: string; from_local_part: string; reply_to: string }) =>
      invokeDomainFn<{ ok: boolean; warning?: string | null }>({ action: "add", ...v }, "The domain could not be added"),
    onSettled: done,
  });
}

export function useCheckEmailDomain() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: () => invokeDomainFn<{ ok: boolean; result: { status: string } }>({ action: "check" }, "The status check failed"),
    onSettled: done,
  });
}

export function useRemoveEmailDomain() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (confirmDomain: string) =>
      invokeDomainFn<{ ok: boolean; warning?: string | null }>({ action: "remove", confirm_domain: confirmDomain }, "The domain could not be removed"),
    onSettled: done,
  });
}

/** Platform admin: remove any organisation's domain (deletes the SES identity first). */
export function usePlatformRemoveEmailDomain() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { domainId: string; confirmDomain: string }) =>
      invokeDomainFn<{ ok: boolean; warning?: string | null }>(
        { action: "remove", domain_id: v.domainId, confirm_domain: v.confirmDomain }, "The domain could not be removed"),
    onSettled: done,
  });
}

export function useSetEmailSender() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: async (v: { from_name: string; from_local_part: string; reply_to: string }) => {
      const { error } = await dbRpc("set_tenant_email_sender", {
        p_from_name: v.from_name, p_from_local_part: v.from_local_part, p_reply_to: v.reply_to,
      });
      if (error) throw new Error(emailDomainError(error.message));
    },
    onSuccess: done,
  });
}

export function usePlatformEmailDomains() {
  return useQuery({
    queryKey: ["platform-email-domains"],
    queryFn: async () => {
      const { data, error } = await dbRpc<PlatformDomainRow[]>("platform_tenant_email_domains");
      if (error) throw new Error(emailDomainError(error.message));
      return data ?? [];
    },
  });
}

export function usePauseEmailDomain() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: async (v: { domainId: string; reason: string }) => {
      const { error } = await dbRpc("pause_tenant_email_domain", { p_domain_id: v.domainId, p_reason: v.reason });
      if (error) throw new Error(emailDomainError(error.message));
    },
    onSuccess: done,
  });
}

export function useResumeEmailDomain() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: async (v: { domainId: string; note: string; releaseHeld: boolean }) => {
      const { data, error } = await dbRpc<{ held_released: number; held_discarded: number }>("resume_tenant_email_domain", {
        p_domain_id: v.domainId, p_note: v.note, p_release_held: v.releaseHeld,
      });
      if (error) throw new Error(emailDomainError(error.message));
      return data;
    },
    onSuccess: done,
  });
}

/** Platform admin: after confirming a new owner, release a domain another organisation once verified. */
export function useReleaseEmailDomainForTransfer() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: async (v: { domain: string; note: string }) => {
      const { data, error } = await dbRpc<number>("release_email_domain_for_transfer", { p_domain: v.domain, p_note: v.note });
      if (error) throw new Error(emailDomainError(error.message));
      return data;
    },
    onSuccess: done,
  });
}
