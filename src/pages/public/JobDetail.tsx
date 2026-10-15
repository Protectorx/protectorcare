// One live position (public_career_position) with its apply form. The application goes to the
// organisation that published the role (submit-form job_application → an applicant on the position).
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Briefcase, Clock, Building2, MapPin, Loader2, AlertCircle } from "lucide-react";
import { PublicLayout } from "@/components/public/PublicLayout";
import { IntakeForm } from "@/components/public/IntakeForm";
import { Button } from "@/components/ui/button";
import { dbRpc } from "@/integrations/supabase/db";
import {
  careersError, careersPath, employmentTypeLabel, formatCareerDate, positionApplicationForm, type CareerPosition,
} from "@/lib/careers";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function JobDetail() {
  const { slug } = useParams<{ slug: string }>();
  const [params] = useSearchParams();
  const id = slug && UUID_RE.test(slug) ? slug : null;
  const backOrg = params.get("org");
  const backTo = backOrg ? `/jobs/listings?org=${encodeURIComponent(backOrg)}` : "/jobs/listings";

  const pos = useQuery({
    queryKey: ["public_career_position", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await dbRpc<CareerPosition | null>("public_career_position", { _id: id });
      if (error) throw new Error(error.message);
      return data ?? null;
    },
  });

  if (id && pos.isLoading) {
    return <PublicLayout><p className="mx-auto flex max-w-3xl items-center gap-2 px-4 py-24 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading role…</p></PublicLayout>;
  }

  if (id && pos.error) {
    return (
      <PublicLayout>
        <div role="alert" className="mx-auto max-w-3xl px-4 py-24 text-center">
          <AlertCircle className="mx-auto h-8 w-8 text-destructive" aria-hidden="true" />
          <h1 className="mt-3 text-2xl font-bold">{careersError((pos.error as Error).message)}</h1>
          <Button className="mt-6" variant="outline" onClick={() => pos.refetch()}>Try again</Button>
        </div>
      </PublicLayout>
    );
  }

  const job = pos.data;
  if (!job) {
    return (
      <PublicLayout>
        <div className="mx-auto max-w-3xl px-4 py-24 text-center">
          <h1 className="text-2xl font-bold">This role isn't open</h1>
          <p className="mt-2 text-muted-foreground">It may have been filled, closed or removed.</p>
          <Button asChild className="mt-6"><Link to={backTo}>See open roles</Link></Button>
        </div>
      </PublicLayout>
    );
  }

  const orgName = job.org?.name ?? "PRTCAS";
  return (
    <PublicLayout>
      <Helmet>
        <title>{job.title} — Careers — {orgName}</title>
        <meta name="description" content={`Apply for ${job.title} at ${orgName}. ${employmentTypeLabel(job.employment_type)}.`} />
      </Helmet>

      <article className="mx-auto max-w-3xl px-4 py-14">
        <Link to={job.org ? careersPath(job.org) : backTo} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All open roles{job.org && !job.org.is_platform ? ` at ${orgName}` : ""}
        </Link>

        <header className="mt-6 border-b border-border pb-8">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Careers · {orgName}</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{job.title}</h1>
          <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground">
            {job.department && <li className="inline-flex items-center gap-1.5"><Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />{job.department}</li>}
            {job.location && <li className="inline-flex items-center gap-1.5"><MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />{job.location}</li>}
            <li className="inline-flex items-center gap-1.5"><Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />{employmentTypeLabel(job.employment_type)}</li>
            {job.published_at && <li className="inline-flex items-center gap-1.5"><Clock className="h-4 w-4 shrink-0" aria-hidden="true" />Posted {formatCareerDate(job.published_at)}</li>}
            {job.closes_at && <li>Applications close {formatCareerDate(job.closes_at)}</li>}
          </ul>
          <Button asChild size="lg" className="mt-6"><a href="#apply">Apply now</a></Button>
        </header>

        {job.description && (
          <section className="mt-10">
            <h2 className="text-lg font-semibold">About the role</h2>
            <p className="mt-3 whitespace-pre-line text-foreground">{job.description}</p>
          </section>
        )}
        {job.requirements && (
          <section className="mt-8">
            <h2 className="text-lg font-semibold">What you'll need</h2>
            <p className="mt-3 whitespace-pre-line text-foreground">{job.requirements}</p>
          </section>
        )}

        <section id="apply" className="mt-12 scroll-mt-24 rounded-lg border border-border bg-secondary/30 p-6">
          <h2 className="text-lg font-semibold">Apply for this role</h2>
          <p className="mt-1 text-sm text-muted-foreground">Your application goes straight to {orgName}'s recruitment team.</p>
          <div className="mt-4"><IntakeForm config={positionApplicationForm({ id: job.id, title: job.title, orgName })} /></div>
        </section>
      </article>
    </PublicLayout>
  );
}
