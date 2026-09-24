import { useState, useEffect, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { dbUntyped } from "@/integrations/supabase/db";
import { toast } from "sonner";

/**
 * ENCODING, NOT ENCRYPTION. Read this before you rely on it for anything.
 *
 * `secure_messages.encrypted_content` holds the message body XOR-ed against the constant below and
 * base64-ed. The key is a string literal in this file, so it is compiled into the JavaScript bundle
 * and served to every visitor of the site — anyone who opens devtools, or downloads the bundle, has
 * it. Recovering a message body from the stored column is one line of code and needs no secret at
 * all, because there is no secret: a repeating-key XOR with a published key is an encoding, exactly
 * like base64 with extra steps.
 *
 * SO, PRECISELY:
 *   * It is NOT end-to-end encryption. The name ENCRYPTION_KEY and the "-e2e-" inside its value are
 *     historical and wrong; MessagingCenter's header used to repeat the claim to participants and
 *     families and no longer does.
 *   * It is NOT encryption at rest in any sense a privacy notice, an NDIS audit or a notifiable-
 *     data-breach assessment would accept. If this table leaked, treat every message as disclosed in
 *     plaintext — do not argue the XOR bought you anything, because it did not.
 *   * It does NOT keep the message from us. The platform operator, the database, the backups, the
 *     logs and anyone with service-role access can read it.
 *   * What it DOES buy is small and real: the column is not human-readable, so a message body does
 *     not land in a casual `select *` in the SQL editor, a screenshot of a support session, or a CSV
 *     export that someone forwards without thinking. Shoulder-surfing, nothing more.
 *
 * The real protections on these messages are RLS on secure_messages, TLS on the wire, and the
 * provider's encrypted volumes — not this function.
 *
 * WHY IT IS STILL HERE. Every existing row is encoded with this exact key, so changing the key or
 * the scheme would render message history unreadable. Replacing it properly means a migration that
 * re-encodes the stored rows (or a dual-read path), a key that lives server-side, and — for genuine
 * end-to-end — per-participant keys the server never holds. That is a project, not an edit. Until
 * then, the honest thing is to describe it accurately rather than to keep a reassuring name on it.
 * Do NOT cite this code as an encryption control in a security questionnaire or a breach assessment.
 */
const ENCRYPTION_KEY = "protectorcare-e2e-key-v1";

function xorEncrypt(text: string, key: string): string {
  const encoded = new TextEncoder().encode(text);
  const keyBytes = new TextEncoder().encode(key);
  const result = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) {
    result[i] = encoded[i] ^ keyBytes[i % keyBytes.length];
  }
  return btoa(String.fromCharCode(...result));
}

function xorDecrypt(encoded: string, key: string): string {
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const keyBytes = new TextEncoder().encode(key);
  const result = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    result[i] = bytes[i] ^ keyBytes[i % keyBytes.length];
  }
  return new TextDecoder().decode(result);
}

/** A message with `content` decoded back to text. "Decrypted" is a misnomer kept because the name is
 *  exported; see the note on ENCRYPTION_KEY for what the encoding is and is not. */
export interface DecryptedMessage {
  id: string;
  threadId: string;
  senderId: string;
  content: string;
  contentType: string;
  isRead: boolean;
  createdAt: string;
  senderName?: string;
}

/**
 * Messaging within a thread. "Secure" here means RLS-scoped and TLS-carried — access control, not
 * cryptography. The body is obfuscated, not encrypted (see ENCRYPTION_KEY above).
 */
export function useSecureMessaging(threadId: string | null) {
  const { user, tenant } = useAuth();
  const qc = useQueryClient();
  const tenantId = tenant?.id;

  // Fetch and decrypt messages
  const { data: messages = [], isLoading } = useQuery({
    queryKey: ["secure_messages", threadId],
    queryFn: async () => {
      if (!threadId) return [];
      const { data, error } = await dbUntyped
        .from("secure_messages")
        .select("*")
        .eq("thread_id", threadId)
        .order("created_at", { ascending: true })
        .limit(200);
      if (error) throw error;

      return (data || []).map((msg: any) => ({
        id: msg.id,
        threadId: msg.thread_id,
        senderId: msg.sender_id,
        content: xorDecrypt(msg.encrypted_content, ENCRYPTION_KEY),
        contentType: msg.content_type,
        isRead: msg.is_read,
        createdAt: msg.created_at,
      })) as DecryptedMessage[];
    },
    enabled: !!threadId,
    refetchInterval: 5000, // Poll every 5s as backup to realtime
  });

  // Subscribe to realtime updates
  useEffect(() => {
    if (!threadId) return;

    const channel = supabase
      .channel(`messages_${threadId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "secure_messages",
          filter: `thread_id=eq.${threadId}`,
        },
        () => {
          qc.invalidateQueries({ queryKey: ["secure_messages", threadId] });
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [threadId]);

  // Send message
  const sendMessage = useMutation({
    mutationFn: async (content: string) => {
      if (!threadId || !tenantId || !user?.id) throw new Error("Not ready");
      const encrypted = xorEncrypt(content, ENCRYPTION_KEY);

      const { error } = await dbUntyped
        .from("secure_messages")
        .insert({
          tenant_id: tenantId,
          thread_id: threadId,
          sender_id: user.id,
          encrypted_content: encrypted,
          content_type: "text",
        });
      if (error) throw error;
      // Update thread timestamp
      await dbUntyped
        .from("message_threads")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", threadId);

      // Audit metadata only (not content)
      logAuditAction(tenantId, user.id, "message_sent", "secure_messages", threadId, null, {
        thread_id: threadId,
        content_length: content.length,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["secure_messages", threadId] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  // Mark messages as read
  const markRead = useCallback(async () => {
    if (!threadId || !user?.id) return;
    await dbUntyped
      .from("secure_messages")
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq("thread_id", threadId)
      .neq("sender_id", user.id)
      .eq("is_read", false);

    await dbUntyped
      .from("thread_participants")
      .update({ last_read_at: new Date().toISOString() })
      .eq("thread_id", threadId)
      .eq("user_id", user.id);
  }, [threadId, user?.id]);

  return { messages, isLoading, sendMessage, markRead };
}

/**
 * Hook for managing message threads.
 */
export function useMessageThreads() {
  const { user, tenant } = useAuth();
  const qc = useQueryClient();
  const tenantId = tenant?.id;

  const { data: threads = [], isLoading } = useQuery({
    queryKey: ["message_threads", tenantId],
    queryFn: async () => {
      if (!tenantId || !user?.id) return [];

      // Get threads the user participates in
      const { data: participations, error: partErr } = await dbUntyped
        .from("thread_participants")
        .select("thread_id")
        .eq("user_id", user.id);
      if (partErr) throw partErr;

      if (!participations?.length) return [];

      const threadIds = participations.map((p: any) => p.thread_id);

      const { data, error } = await dbUntyped
        .from("message_threads")
        .select("*")
        .in("id", threadIds)
        .order("updated_at", { ascending: false });
      if (error) throw error;

      return data || [];
    },
    enabled: !!tenantId && !!user?.id,
  });

  // Create a new thread
  const createThread = useMutation({
    mutationFn: async ({
      threadType,
      title,
      participantIds,
      shiftId,
      clientId,
    }: {
      threadType: "direct" | "group" | "shift" | "client";
      title?: string;
      participantIds: string[];
      shiftId?: string;
      clientId?: string;
    }) => {
      if (!tenantId || !user?.id) throw new Error("Not ready");

      const { data: thread, error } = await dbUntyped
        .from("message_threads")
        .insert({
          tenant_id: tenantId,
          thread_type: threadType,
          title,
          shift_id: shiftId || null,
          client_id: clientId || null,
          created_by: user.id,
        })
        .select("id")
        .single();
      if (error || !thread) throw error ?? new Error("Failed to create conversation");
      // Add all participants including self (creator may add others via the
      // "Thread creator can add participants" RLS policy). Surface failures.
      const allParticipants = [...new Set([user.id, ...participantIds])];
      const { error: partErr } = await dbUntyped.from("thread_participants").insert(
        allParticipants.map((pId) => ({
          thread_id: thread.id,
          user_id: pId,
          role: pId === user.id ? "owner" : "member",
        })),
      );
      if (partErr) throw partErr;

      logAuditAction(tenantId, user.id, "thread_created", "message_threads", thread.id, null, {
        thread_type: threadType,
        participant_count: allParticipants.length,
      });

      return thread;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["message_threads"] });
    },
  });

  return { threads, isLoading, createThread };
}
