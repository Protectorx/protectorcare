// Modernist workspace primitives from the Desktop design handoff: the `.tag` chip and the flat
// `.card` (kicker · title · meta · actions). Radius 0, semantic tokens only.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type TagTone = "accent" | "neutral" | "outline";

const TAG_TONES: Record<TagTone, string> = {
  // accent-100 fill / accent-800 text — "needs a human" or "live".
  accent: "bg-primary/10 text-sidebar-primary",
  // neutral-100 fill / neutral-800 text — settled states.
  neutral: "bg-sidebar-active text-foreground/80",
  // 1px accent rule, accent text — pending / waiting on someone else.
  outline: "border border-primary text-primary",
};

export function Tag({ tone = "neutral", className, children }: { tone?: TagTone; className?: string; children: ReactNode }) {
  return (
    <span className={cn("inline-flex items-center whitespace-nowrap px-2.5 py-[3px] text-[11px] tracking-[0.02em]", TAG_TONES[tone], className)}>
      {children}
    </span>
  );
}

export interface WorkspaceCardProps {
  kicker?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  /** Longer text under a hairline rule (design `.card` body block). */
  body?: ReactNode;
  tag?: ReactNode;
  tone?: TagTone;
  actions?: ReactNode;
  /** Picker-grid density: tighter padding and smaller type. */
  compact?: boolean;
  className?: string;
}

export function WorkspaceCard({ kicker, title, meta, body, tag, tone = "neutral", actions, compact, className }: WorkspaceCardProps) {
  return (
    <div className={cn("flex flex-col bg-card", compact ? "px-3.5 py-3 text-xs" : "p-4", className)}>
      <div className="flex items-baseline justify-between gap-2.5">
        {kicker != null && <span className="text-[10px] uppercase tracking-[0.1em] text-primary">{kicker}</span>}
        {tag != null && <Tag tone={tone} className="ml-auto">{tag}</Tag>}
      </div>
      <div className={cn("mt-1.5 font-bold leading-tight", compact ? "text-[15px]" : "text-[17px]")}>{title}</div>
      {meta != null && <div className="mt-0.5 text-[11px] leading-normal text-foreground/50">{meta}</div>}
      {body != null && <div className="mt-2 border-t border-border pt-2 text-[13px] leading-[1.55]">{body}</div>}
      {actions != null && <div className="mt-3 flex flex-wrap gap-2.5">{actions}</div>}
    </div>
  );
}
