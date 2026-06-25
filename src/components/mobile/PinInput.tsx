import { cn } from "@/lib/utils";
import { Delete } from "lucide-react";

interface Props {
  value: string;
  onChange: (next: string) => void;
  length?: number;
  disabled?: boolean;
}

/**
 * Touch-friendly numeric PIN entry. Renders dots for masked progress and
 * an on-screen keypad. Bypasses the device keyboard so workers can't
 * accidentally trigger autofill.
 */
export function PinInput({ value, onChange, length = 4, disabled }: Props) {
  const digits = Array.from({ length }, (_, i) => value[i]);

  function press(d: string) {
    if (disabled) return;
    if (value.length >= length) return;
    onChange(value + d);
  }

  function back() {
    if (disabled) return;
    onChange(value.slice(0, -1));
  }

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"];

  return (
    <div className="flex flex-col items-center gap-8 w-full">
      <div className="flex items-center justify-center gap-4" aria-label="PIN entry">
        {digits.map((d, i) => (
          <div
            key={i}
            className={cn(
              "h-4 w-4 rounded-full border-2 transition-colors",
              d ? "bg-primary border-primary" : "bg-transparent border-muted-foreground/40",
            )}
          />
        ))}
      </div>

      <div className="grid grid-cols-3 gap-3 w-full max-w-xs">
        {keys.map((k, i) => {
          if (k === "") return <div key={i} />;
          if (k === "back") {
            return (
              <button
                key={i}
                type="button"
                onClick={back}
                disabled={disabled || value.length === 0}
                className="h-16 rounded-2xl bg-muted/50 hover:bg-muted active:bg-muted/80 disabled:opacity-40 flex items-center justify-center transition-colors"
                aria-label="Delete digit"
              >
                <Delete className="h-6 w-6" />
              </button>
            );
          }
          return (
            <button
              key={i}
              type="button"
              onClick={() => press(k)}
              disabled={disabled}
              className="h-16 rounded-2xl bg-muted/50 hover:bg-muted active:bg-muted/80 disabled:opacity-40 text-2xl font-semibold transition-colors"
            >
              {k}
            </button>
          );
        })}
      </div>
    </div>
  );
}
