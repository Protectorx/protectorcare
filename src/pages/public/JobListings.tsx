// Public careers listing — live from Recruitment (public_careers). The platform organisation's roles by
// default; ?org=<slug> shows another organisation's published roles. Load errors are shown as errors,
// never as "no roles".
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { Briefcase, Clock, Building2, MapPin, ArrowRight, Loader2, AlertCircle } from "lucide-react";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dbRpc } from "@/integrations/supabase/db";
import {
  careersError, departmentsOf, employmentTypeLabel, filterPositions, formatCareerDate, type CareersListing,
} from "@/lib/careers";

export default function JobListings() {
  const [params] = useSearchParams();
  const org = (params.get("org") ?? "").trim() || null;
  const [query, setQuery] = useState("");
  const [department, setDepartment] = useState("all");

  const listing = useQuery({
    queryKey: ["public_careers", org],
    queryFn: async () => {
      const { data, error } = await dbRpc<CareersListing>("public_careers", { _org: org });
      if (error) throw new Error(error.message);
      if (!data) throw new Error("empty_response");
      return data;
    },
    retry: (n, e) => !(e as Error).message.includes("org_not_found") && n < 2,
  });

  const positions = useMemo(() => listing.data?.positions ?? [], [listing.data]);
  const departments = useMemo(() => departmentsOf(positions), [positions]);
  const filtered = useMemo(() => filterPositions(positions, query, department), [positions, query, department]);
  const orgName = listing.data?.org.name ?? "PRTCAS";
  const detailSuffix = org ? `?org=${encodeURIComponent(org)}` : "";

  return (
    <PublicLayout>
      <Helmet>
        <title>Open roles — {orgName}</title>
        <meta name="description" content={`Current job openings at ${orgName}.`} />
      </Helmet>

      <div className="mx-auto max-w-5xl px-4 py-14">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Careers</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Open roles{listing.data && !listing.data.org.is_platform ? ` at ${orgName}` : ""}</h1>

        {listing.isLoading && (
          <p className="mt-10 flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading open roles…</p>
        )}

        {listing.error && (
          <div role="alert" className="mt-10 flex items-start gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-5">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <div>
              <p className="font-medium">{careersError((listing.error as Error).message)}</p>
              <div className="mt-3 flex gap-2">
                {!(listing.error as Error).message.includes("org_not_found") && (
                  <Button size="sm" variant="outline" onClick={() => listing.refetch()}>Try again</Button>
                )}
                {org && <Button size="sm" variant="ghost" asChild><Link to="/jobs/listings">See PRTCAS roles</Link></Button>}
              </div>
            </div>
          </div>
        )}

        {listing.data && (
          <>
            {positions.length > 0 && (
              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by title, team or location…"
                       aria-label="Search jobs" className="sm:max-w-md" />
                {departments.length > 0 && (
                  <select value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Filter by department"
                          className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground">
                    <option value="all">All departments</option>
                    {departments.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                )}
              </div>
            )}

            {positions.length === 0 ? (
              <div className="mt-10 rounded-md border border-dashed border-border p-8 text-center">
                <p className="font-medium">{orgName} has no open roles right now.</p>
                <p className="mt-1 text-sm text-muted-foreground">New roles appear here as soon as they're published.</p>
              </div>
            ) : (
              <>
                <p className="mt-4 text-sm text-muted-foreground">{filtered.length} of {positions.length} open {positions.length === 1 ? "role" : "roles"}.</p>
                <ul className="mt-6 space-y-4" aria-label="Job listings">
                  {filtered.map((job) => (
                    <li key={job.id}>
                      <article className="rounded-lg border border-border bg-card p-5 shadow-sm transition-shadow hover:shadow-md">
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0 flex-1">
                            <h2 className="text-xl font-semibold tracking-tight">
                              <Link to={`/jobs/listings/${job.id}${detailSuffix}`} className="hover:text-primary">{job.title}</Link>
                            </h2>
                            <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground">
                              {job.department && <li className="inline-flex items-center gap-1.5"><Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />{job.department}</li>}
                              {job.location && <li className="inline-flex items-center gap-1.5"><MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />{job.location}</li>}
                              <li className="inline-flex items-center gap-1.5"><Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />{employmentTypeLabel(job.employment_type)}</li>
                              {job.published_at && <li className="inline-flex items-center gap-1.5"><Clock className="h-4 w-4 shrink-0" aria-hidden="true" />Posted {formatCareerDate(job.published_at)}</li>}
                              {job.closes_at && <li>Applications close {formatCareerDate(job.closes_at)}</li>}
                            </ul>
                          </div>
                          <Button asChild className="shrink-0">
                            <Link to={`/jobs/listings/${job.id}${detailSuffix}`}>View role <ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" /></Link>
                          </Button>
                        </div>
                      </article>
                    </li>
                  ))}
                </ul>
                {filtered.length === 0 && (
                  <p className="mt-10 rounded-md border border-dashed border-border p-8 text-center text-muted-foreground">
                    No open roles match your search. Clear the filters to see all {positions.length}.
                  </p>
                )}
              </>
            )}
          </>
        )}

        <p className="mt-10 text-sm text-muted-foreground">
          Can&apos;t find the right fit?{" "}
          <Link to="/contact" className="font-medium text-primary underline">Contact us</Link>{" "}
          — we&apos;re always interested in hearing from talented people.
        </p>
      </div>
    </PublicLayout>
  );
}
