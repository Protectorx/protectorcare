// Updates for the participant / family login: request decisions, visit cancellations, invoice query
// outcomes and incident alerts (the design's "you're notified immediately if an incident is
// reported"). The server writes these to the person's own notifications; nothing else showed them
// in the phone portal. Opening the screen marks what was shown as read.
import { orgToday } from "@/lib/org-date";
import { useEffect } from "react";
import { usePortal } from "@/components/mobile/PortalLayout";
import { useMarkNotificationsRead, usePortalHome, usePortalNotifications } from "@/hooks/use-mobile-portal";
import { dayLabel } from "@/lib/mobile-portal";
import { clock12 } from "@/lib/worker-shift";
import { LoadFail, Spinner, h1, muted, sub } from "./ui";

export default function Inbox() {
  const ctx = usePortal();
  const q = usePortalNotifications();
  const home = usePortalHome();
  const today = home.data?.today ?? orgToday();
  const mark = useMarkNotificationsRead();
  const unreadIds = (q.data ?? []).filter((n) => !n.is_read).map((n) => n.id);
  const key = unreadIds.join(",");
  useEffect(() => {
    if (key) mark.mutate(key.split(","));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mark once per distinct unread set
  }, [key]);

  return (
    <div data-screen-label="Updates">
      <div style={h1}>Updates</div>
      <div style={sub}>{ctx.role === "family" ? `News about ${ctx.client?.first_name ?? "their"} care, newest first.` : "News about your care and requests, newest first."}</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="your updates" retry={() => q.refetch()} />}
      <div style={{ marginTop: 14 }}>
        {q.data?.length === 0 && <div style={muted}>Nothing yet — decisions on your requests and other news appear here.</div>}
        {q.data?.map((n) => (
          <div key={n.id} style={{ padding: "12px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
              <span style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.4 }}>{n.title}</span>
              {!n.is_read && <span className="tag tag-accent" style={{ flex: "0 0 auto" }}>New</span>}
            </div>
            {n.message && <div style={{ fontSize: 13, lineHeight: 1.5, color: "var(--color-neutral-700)", marginTop: 4 }}>{n.message}</div>}
            <div style={{ fontSize: 11, color: "var(--color-neutral-500)", marginTop: 4 }}>{dayLabel(new Date(n.created_at).toLocaleDateString("en-CA"), today)} · {clock12(n.created_at)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
