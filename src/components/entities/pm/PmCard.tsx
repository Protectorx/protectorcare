// The Desktop design's full `.card` for Plan Manager sections: kicker + tag, title, meta, an optional
// body under a 1px rule, and actions. (WorkspaceCard has no body slot.)
import type { ReactNode } from "react";
import { Tag, type TagTone } from "@/components/workspace/primitives";

export function PmCard({ kicker, title, meta, body, tag, tone = "neutral", actions }: {
  kicker?: ReactNode; title: ReactNode; meta?: ReactNode; body?: ReactNode; tag?: ReactNode; tone?: TagTone; actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col bg-card p-4">
      <div className="flex items-baseline justify-between gap-2.5">
        {kicker != null && <span className="text-[10px] uppercase tracking-[0.1em] text-primary">{kicker}</span>}
        {tag != null && <Tag tone={tone} className="ml-auto">{tag}</Tag>}
      </div>
      <div className="mt-1.5 text-[17px] font-bold leading-tight">{title}</div>
      {meta != null && <div className="mt-0.5 text-[11px] leading-normal text-foreground/50">{meta}</div>}
      {body != null && <div className="mt-2 border-t border-border pt-2 text-[13px] leading-[1.55]">{body}</div>}
      {actions != null && <div className="mt-3 flex flex-wrap gap-2.5">{actions}</div>}
    </div>
  );
}
