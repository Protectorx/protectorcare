// A private calendar link (P11): make one, copy it into Google, Outlook or Apple Calendar, make a new one (which stops
// your old one), or stop it. The link is shown once, right after it is made; afterwards only its last four characters.
// The participant also sees and can stop a family member's link of their calendar. With `manage`, the office's view:
// every link of the calendar, each with Stop, and no way to make one (staff do not make links).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CalendarPlus, Copy } from "lucide-react";
import { toast } from "sonner";
import { calendarFeedApi, calendarFeedUrl, type CalendarKind } from "@/lib/calendar-feed";

interface Props {
  kind: CalendarKind;
  subjectId: string;
  title?: string;
  /** The office's view: list and stop links, never make one. */
  manage?: boolean;
}

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "not yet";

export function CalendarFeedCard({ kind, subjectId, title, manage = false }: Props) {
  const qc = useQueryClient();
  const [fresh, setFresh] = useState<string | null>(null);
  const key = ["calendar_feeds", kind, subjectId];
  const { data, error, isLoading } = useQuery({
    queryKey: key,
    queryFn: () => calendarFeedApi.list(kind, subjectId),
  });
  const feeds = data ?? [];
  const mine = feeds.find((f) => f.mine) ?? null;
  const others = feeds.filter((f) => !f.mine);
  const create = useMutation({
    mutationFn: () => calendarFeedApi.create(kind, subjectId),
    onSuccess: (r) => {
      setFresh(calendarFeedUrl(r.token));
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => calendarFeedApi.revoke(id),
    onSuccess: (_r, id) => {
      if (mine && id === mine.id) setFresh(null);
      toast.success("Calendar link stopped. Calendars that used it stop updating.");
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy: select the link and copy it.");
    }
  };
  const stop = (id: string) => (
    <Button size="sm" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate(id)}>Stop this link</Button>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CalendarPlus className="h-4 w-4" />
          {title ?? (manage ? "Calendar links" : kind === "worker" ? "My shifts in my calendar" : "Visits and appointments in your calendar")}
        </CardTitle>
        <CardDescription>
          {manage
            ? "Private calendar links made for this calendar. Stop one if it may have been shared."
            : "A private link for Google, Outlook or Apple Calendar. It shows times, a first name and the suburb, never full names, addresses or meeting links. Anyone with the link can see the calendar, so keep it to yourself."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {error ? <p className="text-destructive">{(error as Error).message}</p> : null}
        {!manage && fresh ? (
          <div className="space-y-2 rounded-md border p-3">
            <p className="font-medium">Your calendar link (shown only now):</p>
            <div className="flex gap-2">
              <Input readOnly value={fresh} aria-label="Calendar link" onFocus={(e) => e.currentTarget.select()} />
              <Button size="sm" variant="outline" onClick={() => copy(fresh)} aria-label="Copy calendar link">
                <Copy className="h-4 w-4" />
              </Button>
            </div>
            <ul className="list-disc pl-5 text-muted-foreground">
              <li>Google Calendar: Other calendars, +, From URL, then paste the link.</li>
              <li>Outlook: Add calendar, Subscribe from web, then paste the link.</li>
              <li>Apple Calendar: File, New Calendar Subscription, then paste the link.</li>
              <li>Calendars update every few hours. If you had an older link, remove that calendar from your app.</li>
            </ul>
          </div>
        ) : !manage && mine ? (
          <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
            Your link ending in <span className="font-mono">{mine.hint}</span> is on. Last read by a calendar: {when(mine.last_used_at)}.
            {stop(mine.id)}
          </p>
        ) : !manage && !isLoading ? (
          <p className="text-muted-foreground">No calendar link yet.</p>
        ) : null}
        {(manage ? feeds : others).length > 0 && (
          <div className="space-y-1">
            {!manage && <p className="font-medium">Links other people made for this calendar:</p>}
            <ul className="space-y-1">
              {(manage ? feeds : others).map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  Link ending in <span className="font-mono">{f.hint}</span>, made {when(f.created_at)}, last read {when(f.last_used_at)}.
                  {stop(f.id)}
                </li>
              ))}
            </ul>
          </div>
        )}
        {manage && !isLoading && feeds.length === 0 && <p className="text-muted-foreground">No calendar links.</p>}
        {!manage && (
          <Button size="sm" disabled={create.isPending} onClick={() => create.mutate()}>
            {mine || fresh ? "Make a new link (stops your old one)" : "Make a calendar link"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
