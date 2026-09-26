// Worker design → Invitation: the message the worker was sent and "You're invited" from the
// provider. The design shows a text message; invites go out by email, so that's what it says.
import { useNavigate, useParams } from "react-router-dom";
import { format, isToday, isYesterday } from "date-fns";
import { Loader2 } from "lucide-react";
import { useInvitePreview } from "@/hooks/use-worker-invite";
import { ProviderLogo, screenPad } from "@/components/mobile/auth-kit";
import { brandVars } from "@/lib/worker-auth";

const sentLabel = (iso: string) => {
  const d = new Date(iso);
  const day = isToday(d) ? "today" : isYesterday(d) ? "yesterday" : format(d, "EEE d MMM");
  return `${day} ${format(d, "h:mm a")}`;
};

export default function SetupWelcome() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { data: inv, isLoading, isError } = useInvitePreview(token);

  if (isLoading) {
    return <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}><Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} /></div>;
  }
  if (isError || !inv) {
    return (
      <div data-screen-label="Invitation" style={screenPad}>
        <div style={{ borderTop: "2px solid var(--color-divider)", paddingTop: 14 }}>
          <div style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700 }}>Invite unavailable</div>
          <div style={{ fontSize: 13, color: "var(--color-neutral-700)", lineHeight: 1.55, marginTop: 8 }}>This invite link has expired or been used. Ask your manager for a new one.</div>
        </div>
        <div style={{ marginTop: "auto", paddingTop: 16 }}>
          <button className="btn btn-ghost btn-block" onClick={() => navigate("/m/login")} style={{ minHeight: 44 }}>Already set up? Sign in</button>
        </div>
      </div>
    );
  }

  const p = inv.provider_name;
  const link = `${window.location.host}/m/setup/${(token ?? "").slice(0, 4)}…`;
  return (
    <div data-screen-label="Invitation" style={{ ...screenPad, ...brandVars(inv.brand_color) }}>
      <div style={{ borderTop: "2px solid var(--color-divider)", paddingTop: 14 }}>
        <div style={{ fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>Email · {sentLabel(inv.sent_at)}</div>
      </div>
      <div style={{ background: "var(--color-neutral-200)", border: "1px solid var(--color-neutral-300)", padding: "12px 14px", marginTop: 14, maxWidth: "88%", fontSize: 13, lineHeight: 1.55 }}>
        {p}: Hi {inv.first_name ?? "there"}, {inv.inviter_name ?? "your manager"} has invited you to join {p} as a support worker. Open the worker app and set up your account:{" "}
        <span style={{ color: "var(--color-accent-700)", textDecoration: "underline" }}>{link}</span>
      </div>
      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 24, paddingTop: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <ProviderLogo url={inv.logo_url} size={52} />
          <div>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 12, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--color-accent-700)" }}>{p}</div>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700, marginTop: 2 }}>You’re invited</div>
          </div>
        </div>
        <div style={{ fontSize: 13, color: "var(--color-neutral-700)", lineHeight: 1.55, marginTop: 12 }}>
          Invited by <strong>{[inv.inviter_name ?? "your manager", inv.inviter_role].filter(Boolean).join(" · ")}</strong>. Accepting links your worker profile to {p} — a quick onboarding follows if you haven’t worked with them before.
        </div>
      </div>
      <div style={{ marginTop: "auto", paddingTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
        <button className="btn btn-primary btn-block" onClick={() => navigate(`/m/setup/${token}/onboard`)} style={{ minHeight: 48 }}>Accept invitation</button>
        <button className="btn btn-ghost btn-block" onClick={() => navigate("/m/login")} style={{ minHeight: 44 }}>Already set up? Sign in</button>
      </div>
    </div>
  );
}
