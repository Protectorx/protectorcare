// Team Chat — types and error wording. Server: 20260930050100_team_chat.sql.

export interface ChatChannel {
  id: string;
  name: string;
  description: string | null;
  is_private: boolean;
  is_default: boolean;
  is_member: boolean;
  my_role: "owner" | "member" | null;
  can_manage: boolean;
  members: number;
  last_message_at: string | null;
  unread: number;
}

export interface ChatPerson {
  user_id: string;
  name: string;
  unread: number;
  last_at: string | null;
}

export interface ChatOverview {
  me: string;
  is_manager: boolean;
  channels: ChatChannel[];
  people: ChatPerson[];
}

export interface ChatMessage {
  id: string;
  author_id: string | null;
  author: string;
  body: string;
  created_at: string;
  mine: boolean;
  is_read?: boolean;
}

export type ChatTarget = { kind: "channel"; id: string } | { kind: "dm"; id: string };

/** "product-updates" style names: lower case, spaces to hyphens — the same rule the server applies. */
export function channelSlug(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
}

/** People sorted by most recent conversation first, then name. */
export function sortPeople(people: ChatPerson[]): ChatPerson[] {
  return [...people].sort((a, b) => {
    if (a.last_at && b.last_at) return b.last_at.localeCompare(a.last_at);
    if (a.last_at) return -1;
    if (b.last_at) return 1;
    return a.name.localeCompare(b.name);
  });
}

const ERRORS: Record<string, string> = {
  chat_not_enabled: "Team Chat isn't switched on for your organisation. An admin can turn it on in Apps & modules.",
  not_authorised: "Team Chat is for your organisation's staff and workers.",
  unauthenticated: "Please sign in again.",
  invalid_channel_name: "Channel names need 2–60 characters.",
  channel_exists: "A channel with that name already exists.",
  channel_not_found: "That channel no longer exists or you can't see it.",
  channel_private: "That channel is private — ask its owner to add you.",
  channel_archived: "That channel is archived.",
  cannot_leave_default: "Everyone stays in #general.",
  cannot_archive_default: "#general can't be archived.",
  message_required: "Write a message first.",
  message_too_long: "Keep messages under 4,000 characters.",
  person_not_found: "That person isn't on your team.",
  cannot_message_self: "You can't message yourself.",
  description_too_long: "Keep the description under 300 characters.",
};

export function chatError(message: string | undefined | null): string {
  const m = message ?? "";
  for (const key of Object.keys(ERRORS)) if (m.includes(key)) return ERRORS[key];
  return m || "Something went wrong — please try again.";
}
