import { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  /** A second way forward (outline button next to the main action). */
  secondaryAction?: { label: string; onClick: () => void; icon?: LucideIcon };
}

export function EmptyState({ icon: Icon, title, description, actionLabel, onAction, secondaryAction }: EmptyStateProps) {
  const SecondaryIcon = secondaryAction?.icon;
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="h-16 w-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
        <Icon className="h-8 w-8 text-primary" />
      </div>
      <h3 className="text-lg font-semibold mb-1">{title}</h3>
      <p className="text-sm text-muted-foreground max-w-sm mb-6">{description}</p>
      {((actionLabel && onAction) || secondaryAction) && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {actionLabel && onAction && (
            <Button onClick={onAction} size="sm">
              <Plus className="h-4 w-4 mr-1" />
              {actionLabel}
            </Button>
          )}
          {secondaryAction && (
            <Button onClick={secondaryAction.onClick} size="sm" variant="outline">
              {SecondaryIcon && <SecondaryIcon className="h-4 w-4 mr-1" />}
              {secondaryAction.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
