// Worker design → "Participant messages" / "Family messages": the secure thread with the coordinator.
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalAction, usePortalMessages } from "@/hooks/use-mobile-portal";
import { firstName } from "@/lib/mobile-portal";
import { LoadFail, Spinner, Thread, h1 } from "./ui";

export default function ClientMessages() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const q = usePortalMessages();
  const send = usePortalAction<{ _body: string }>("mportal_send_message", { keys: ["mp-messages"] });
  const coord = q.data?.coordinator ?? ctx.coordinator ?? null;
  const coordName = coord?.split(",")[0]?.trim() || null;
  return (
    <div data-screen-label={family ? "Family messages" : "Participant messages"} style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div style={h1}>Messages</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="messages" retry={() => q.refetch()} />}
      {q.data && (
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
