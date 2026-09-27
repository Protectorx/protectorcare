import { useState, useRef, useEffect, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { StoredImage } from "@/components/StoredImage";
import { Textarea } from "@/components/ui/textarea";
import { PresenceIndicator } from "@/components/PresenceIndicator";
import { dbUntyped } from "@/integrations/supabase/db";

interface MentionInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  onSubmit?: () => void;
  onMentions?: (userIds: string[]) => void;
}

export function MentionInput({ value, onChange, placeholder, className, onSubmit, onMentions }: MentionInputProps) {
  const { tenant, user } = useAuth();
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { data: members = [] } = useQuery({
    queryKey: ["mention_members", tenant?.id],
    queryFn: async () => {
      if (!tenant) return [];
      const { data, error } = await supabase
        .from("profiles")
        .select("id, full_name, avatar_url")
        .eq("tenant_id", tenant.id);
      if (error) throw error;
      return (data || []).filter((p: any) => p.id !== user?.id);
    },
    enabled: !!tenant,
    staleTime: 60_000,
  });

  const { data: presenceMap = {} } = useQuery({
    queryKey: ["mention_presence", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("user_presence").select("user_id, status");
      if (error) throw error;
      const map: Record<string, string> = {};
      (data || []).forEach((p: any) => { map[p.user_id] = p.status; });
      return map;
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const filtered = members.filter((m: any) =>
    m.full_name?.toLowerCase().includes(mentionQuery.toLowerCase())
  ).slice(0, 5);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    const pos = e.target.selectionStart || 0;
    onChange(val);
    setCursorPos(pos);

    // Check if we're in a mention context
    const textBefore = val.slice(0, pos);
    const atMatch = textBefore.match(/@(\w*)$/);
    if (atMatch) {
      setMentionQuery(atMatch[1]);
      setShowSuggestions(true);
    } else {
      setShowSuggestions(false);
    }
  }, [onChange]);

  const insertMention = (member: any) => {
    const textBefore = value.slice(0, cursorPos);
    const atIndex = textBefore.lastIndexOf("@");
    const before = value.slice(0, atIndex);
    const after = value.slice(cursorPos);
    const newValue = `${before}@${member.full_name} ${after}`;
    onChange(newValue);
    setShowSuggestions(false);

    // Extract all mentioned user IDs
    const mentionedNames = newValue.match(/@[\w\s]+/g) || [];
    const mentionedIds = members
      .filter((m: any) => mentionedNames.some(n => n.slice(1).trim() === m.full_name))
      .map((m: any) => m.id);
    onMentions?.(mentionedIds);

    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !showSuggestions) {
      e.preventDefault();
      onSubmit?.();
    }
    if (e.key === "Escape") setShowSuggestions(false);
  };

  return (
    <div className="relative">
      <Textarea
        ref={textareaRef}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder || "Type @ to mention someone..."}
        className={className}
      />
      {showSuggestions && filtered.length > 0 && (
        <div className="absolute bottom-full left-0 mb-1 w-64 bg-popover border rounded-md shadow-lg z-50 py-1">
          {filtered.map((m: any) => (
            <button
              key={m.id}
              type="button"
              onClick={() => insertMention(m)}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted/50 transition-colors text-left"
            >
              <div className="relative">
                <StoredImage
                  value={m.avatar_url}
                  className="h-6 w-6 rounded-full object-cover"
                  fallback={
                    <div className="h-6 w-6 rounded-full bg-primary/10 flex items-center justify-center text-[10px] font-bold text-primary">
                      {m.full_name?.charAt(0) || "?"}
                    </div>
                  }
                />
                <PresenceIndicator
                  status={(presenceMap as any)[m.id] || "offline"}
                  size="sm"
                  className="absolute -bottom-0.5 -right-0.5"
                />
              </div>
              <span className="truncate">{m.full_name || "Unknown"}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
