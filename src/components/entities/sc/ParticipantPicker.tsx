import { cn } from "@/lib/utils";

export interface PickerParticipant {
  id: string;
  name: string;
}

/** Design option-chip row (2px rule; the chosen chip fills with the text colour). */
export function ParticipantPicker({ participants, value, onChange }: { participants: PickerParticipant[]; value: string | null; onChange: (id: string) => void }) {
  if (participants.length === 0) return null;
  return (
    <div role="radiogroup" aria-label="Participant" className="mb-[18px] flex flex-wrap gap-1.5">
      {participants.map((p) => {
        const on = p.id === value;
        return (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(p.id)}
            className={cn(
              "min-h-10 border-2 px-3.5 py-2 text-left text-[13px] font-semibold transition-colors",
              on ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground hover:bg-accent",
            )}
          >
            {p.name}
          </button>
        );
      })}
    </div>
  );
}
