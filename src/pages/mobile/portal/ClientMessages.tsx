// Worker design → "Participant messages" / "Family messages": the secure thread with the coordinator,
// plus (participants only) any conversation a subcontractor delivering their support started (G13).
import { useEffect, useState } from "react";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalAction, usePortalMessages } from "@/hooks/use-mobile-portal";
import { firstName } from "@/lib/mobile-portal";
import { LoadFail, Spinner, Thread, h1 } from "./ui";

const CARE_TEAM = "care-team";

export default function ClientMessages() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const q = usePortalMessages();
  const send = usePortalAction<{ _body: string }>("mportal_send_message", { keys: ["mp-messages"] });
  const sendProvider = usePortalAction<{ _thread_id: string; _body: string }>("mportal_send_sub_message", { keys: ["mp-messages"] });
  const markRead = usePortalAction<{ _thread_id: string }>("mportal_mark_sub_thread_read", { keys: ["mp-messages"] });
  const [active, setActive] = useState<string>(CARE_TEAM);
  const coord = q.data?.coordinator ?? ctx.coordinator ?? null;
  const coordName = coord?.split(",")[0]?.trim() || null;
  const providers = q.data?.other_threads ?? [];
  const provider = providers.find((t) => t.thread_id === active) ?? null;
  const unreadActive = provider?.unread ?? 0;
  const markReadMutate = markRead.mutate;

  // Opening a provider conversation marks it read (the coordinator thread is marked on fetch).
  useEffect(() => {
    if (provider && unreadActive > 0) markReadMutate({ _thread_id: provider.thread_id });
  }, [provider, unreadActive, markReadMutate]);

  return (
    <div data-screen-label={family ? "Family messages" : "Participant messages"} style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div style={h1}>Messages</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="messages" retry={() => q.refetch()} />}
      {q.data && providers.length > 0 && (
        <div role="tablist" aria-label="Conversations" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          {[{ id: CARE_TEAM, label: coordName ? `${firstName(coordName)} · coordinator` : "Care team", unread: 0 },
            ...providers.map((t) => ({ id: t.thread_id, label: t.with, unread: t.unread }))].map((tab) => (
            <button
              key={tab.id} role="tab" aria-selected={active === tab.id} type="button" onClick={() => setActive(tab.id)}
              style={{ padding: "6px 10px", fontSize: 12, border: "1px solid var(--color-neutral-300)",
                       background: active === tab.id ? "var(--color-accent-100)" : "transparent", color: "var(--color-text)" }}
            >
              {tab.label}{tab.unread > 0 ? ` · ${tab.unread} new` : ""}
            </button>
          ))}
        </div>
      )}
      {q.data && provider && (
        <Thread
          messages={provider.messages}
          sending={sendProvider.isPending}
          onSend={(t) => sendProvider.mutate({ _thread_id: provider.thread_id, _body: t })}
          placeholder={`Message ${provider.with}…`}
          header={<span style={{ letterSpacing: ".12em", textTransform: "uppercase" }}>{provider.with} · Your provider</span>}
        />
      )}
      {q.data && !provider && (
        <Thread
          messages={q.data.messages}
          sending={send.isPending}
          onSend={(t) => send.mutate({ _body: t })}
          placeholder={`Message ${firstName(coordName) || "your care team"}…`}
          header={<span style={{ letterSpacing: ".12em", textTransform: "uppercase" }}>{coordName ? `${coordName} · ${family ? `${ctx.client?.first_name}’s coordinator` : "Your coordinator"}` : "Your care team"}</span>}
        />
      )}
    </div>
  );
}
