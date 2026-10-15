// Knowledge Base — types, grouping and error wording. Server: 20260930050200_knowledge_base.sql.

export interface KbArticle {
  id: string;
  title: string;
  body: string;
  category: string;
  audience: "team" | "managers";
  status: "draft" | "published" | "archived";
  requires_ack: boolean;
  version: number;
  published_at: string | null;
  updated_at: string | null;
  updated_by_name: string | null;
  my_ack_at: string | null;
}

export interface KbLibrary {
  can_edit: boolean;
  articles: KbArticle[];
}

export interface KbAckReport {
  version: number;
  people: Array<{ user_id: string; name: string; acknowledged_at: string | null; earlier_version_at: string | null }>;
}

/** A published article that asks for confirmation and the viewer hasn't confirmed this version. */
export const needsMyAck = (a: Pick<KbArticle, "requires_ack" | "status" | "my_ack_at">) =>
  a.requires_ack && a.status === "published" && !a.my_ack_at;

/** Categories A–Z, "General" first; articles keep their order within a category. */
export function groupByCategory<T extends { category: string }>(articles: T[]): Array<[string, T[]]> {
  const map = new Map<string, T[]>();
  for (const a of articles) {
    const k = a.category.trim() || "General";
    map.set(k, [...(map.get(k) ?? []), a]);
  }
  return [...map.entries()].sort(([a], [b]) => (a === "General" ? -1 : b === "General" ? 1 : a.localeCompare(b)));
}

const ERRORS: Record<string, string> = {
  knowledge_not_enabled: "The Knowledge Base isn't switched on for your organisation. An admin can turn it on in Apps & modules.",
  not_authorised: "The Knowledge Base is for your organisation's staff and workers.",
  unauthenticated: "Please sign in again.",
  invalid_title: "Titles need 3–200 characters.",
  body_too_long: "The article is too long (50,000 characters at most).",
  invalid_category: "Give the article a category (up to 60 characters).",
  article_not_found: "That article no longer exists or you can't see it.",
  article_not_published: "Only published articles can be confirmed.",
  empty_article: "Write the article before publishing it.",
};

export function kbError(message: string | undefined | null): string {
  const m = message ?? "";
  for (const key of Object.keys(ERRORS)) if (m.includes(key)) return ERRORS[key];
  return m || "Something went wrong — please try again.";
}
