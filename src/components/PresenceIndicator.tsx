import { cn } from "@/lib/utils";

interface PresenceIndicatorProps {
  status: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const statusColors: Record<string, string> = {
  online: "bg-success",
  away: "bg-warning",
  busy: "bg-destructive",
  in_call: "bg-info",
  offline: "bg-muted-foreground/40",
};

const statusLabels: Record<string, string> = {
  online: "Online",
  away: "Away",
  busy: "Do not disturb",
  in_call: "In a call",
  offline: "Offline",
};

const sizes = {
  sm: "h-2 w-2",
  md: "h-2.5 w-2.5",
  lg: "h-3 w-3",
};

export function PresenceIndicator({ status, size = "sm", className }: PresenceIndicatorProps) {
  return (
    <span
      title={statusLabels[status] || "Unknown"}
      className={cn(
        "rounded-full inline-block shrink-0 ring-2 ring-background",
        sizes[size],
        statusColors[status] || statusColors.offline,
        status === "online" && "animate-pulse",
        className
      )}
    />
  );
}
