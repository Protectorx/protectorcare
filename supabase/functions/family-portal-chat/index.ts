// Live Chat for the family/client portal. A token-authenticated family member can
// open a chat session, send messages, and poll for staff replies. Sessions are
// scoped to the family_portal_user who started them (family_user_id) so nobody can
// read another family's chat. Staff answer from the Live Chat inbox (/live-chat).
//
// Auth mirrors family-portal-feedback: logged-in family member (JWT) OR legacy
// access_token resolved via family_portal_user_from_token (hash + revoked/expired).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const MAX_MSG_LEN = 2000;

serveWithSentry("family-portal-chat", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const body = await req.json().catch(() => ({} as any));
  const { access_token, action, session_id, message } = body;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // ── Resolve the family user (JWT first, then legacy token) ──
  const SEL = "id, client_id, tenant_id, name";
  let familyUser: any = null;
  const authHeader = req.headers.get("Authorization") || "";
  const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (jwt && jwt !== anonKey) {
    const { data: userData } = await supabase.auth.getUser(jwt);
    const uid = userData?.user?.id;
    if (uid) {
      const { data: rows } = await supabase.from("family_portal_users").select(SEL)
        .eq("user_id", uid).eq("is_active", true)
          // Same validity as the phone portal (_mportal_viewer): a withdrawn, unapproved or expired
          // contact keeps no access just because their login still works.
          .is("revoked_at", null).eq("approval_status", "approved")
          .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`).order("created_at", { ascending: false }).limit(1);
      familyUser = rows?.[0] || null;
    }
  }
  if (!familyUser) {
    if (!access_token || typeof access_token !== "string") {
      return json({ error: "Missing authentication" }, 400);
    }
    const { data: resolved } = await supabase.rpc("family_portal_user_from_token", { _token: access_token });
    const tokenUser = Array.isArray(resolved) ? resolved[0] : resolved;
    if (tokenUser?.user_id) {
      const { data: fu } = await supabase.from("family_portal_users").select(SEL).eq("id", tokenUser.user_id).maybeSingle();
      familyUser = fu || null;
    }
  }
  if (!familyUser) return json({ error: "Invalid or expired token" }, 401);

  const loadMessages = async (sid: string) => {
    const { data } = await supabase.from("chat_messages")
      .select("id, sender_type, body, created_at").eq("session_id", sid).order("created_at", { ascending: true }).limit(200);
    return data ?? [];
  };

  // Ownership: the session must belong to this family user.
  const ownSession = async (sid: string) => {
    const { data } = await supabase.from("chat_sessions")
      .select("id, status, family_user_id, tenant_id").eq("id", sid).maybeSingle();
    if (!data || data.family_user_id !== familyUser.id) return null;
    return data;
  };

  // ── open: return this family user's existing (non-ended) session, if any.
  //    A session is NOT created here — it's created lazily on the first message,
  //    so simply opening the widget never spams empty "waiting" sessions. ──
  if (action === "open") {
    const { data: existing } = await supabase.from("chat_sessions")
      .select("id, status").eq("family_user_id", familyUser.id).neq("status", "ended")
      .order("started_at", { ascending: false }).limit(1).maybeSingle();
    if (!existing?.id) return json({ session_id: null, messages: [] });
    return json({ session_id: existing.id, messages: await loadMessages(existing.id) });
  }

  // ── send: post a family message; create the session on the FIRST message ──
  if (action === "send") {
    const text = String(message || "").trim();
    if (!text) return json({ error: "Message required" }, 400);
    if (text.length > MAX_MSG_LEN) return json({ error: "Message too long" }, 400);

    let session: any = null;
    if (session_id) {
      session = await ownSession(String(session_id));
      if (!session) return json({ error: "Session not found" }, 404);
      if (session.status === "ended") return json({ error: "This chat has ended" }, 409);
    } else {
      const { data: created, error: cErr } = await supabase.from("chat_sessions").insert({
        tenant_id: familyUser.tenant_id,
        family_user_id: familyUser.id,
        visitor_name: familyUser.name || "Family member",
        status: "waiting",
        started_at: new Date().toISOString(),
      }).select("id, tenant_id").single();
      if (cErr || !created) return json({ error: "Could not start chat" }, 500);
      session = { id: created.id, tenant_id: created.tenant_id };
    }

    const { error: mErr } = await supabase.from("chat_messages").insert({
      session_id: session.id,
      tenant_id: session.tenant_id,
      sender_type: "family",
      body: text,
    });
    if (mErr) return json({ error: "Could not send message" }, 500);

    // ── Laya AI Integration ──
    try {
      const layaRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/laya-engine`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          state: text,
          event_type: "family_chat",
          tenant_id: session.tenant_id,
        }),
      });

      if (layaRes.ok) {
        const { decisions } = await layaRes.json();
        const decision = decisions?.[0];

        if (decision && decision.payload?.answers?.urgency?.score > 1.5) {
          await supabase.from("chat_sessions").update({ status: "urgent" }).eq("id", session.id);
        }
      }
    } catch (e) {
      console.error("[LayaChat] Error calling laya-engine:", e);
    }

    return json({ ok: true, session_id: session.id, messages: await loadMessages(session.id) });
  }

  // ── poll: return messages for an owned session ──
  if (action === "poll") {
    if (!session_id) return json({ error: "session_id required" }, 400);
    const session = await ownSession(String(session_id));
    if (!session) return json({ error: "Session not found" }, 404);
    return json({ session_id: session.id, status: session.status, messages: await loadMessages(session.id) });
  }

  return json({ error: "Unknown action" }, 400);
});
