import { Link, useParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { ArrowLeft, Briefcase, Clock, Building2 } from "lucide-react";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { formatJobPostedDate, getJobBySlug } from "@/content/jobListings";

export default function JobDetail() {
  const { slug } = useParams<{ slug: string }>();
  const job = slug ? getJobBySlug(slug) : undefined;

  if (!job) {
    return (
      <PublicLayout>
        <div className="mx-auto max-w-3xl px-4 py-24 text-center">
          <h1 className="text-2xl font-bold">Role not found</h1>
          <p className="mt-2 text-muted-foreground">This job listing may have been filled or removed.</p>
          <Button asChild className="mt-6">
            <Link to="/jobs/listings">Back to open roles</Link>
          </Button>
        </div>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <Helmet>
        <title>
          {job.title} — Careers — PRTCAS
        </title>
        <meta
          name="description"
          content={`Apply for ${job.title} at PRTCAS. ${job.employmentType}.`}
        />
      </Helmet>

      <article className="mx-auto max-w-3xl px-4 py-14">
        <Link
          to="/jobs/listings"
          className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          All open roles
        </Link>

        <header className="mt-6 border-b border-border pb-8">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Careers</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{job.title}</h1>
          <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground">
            {job.department && (
              <li className="inline-flex items-center gap-1.5">
                <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                {job.department}
              </li>
            )}
            <li className="inline-flex items-center gap-1.5">
              <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
              {job.employmentType} · {job.employmentTerm} · {job.experienceLevel}
            </li>
            <li className="inline-flex items-center gap-1.5">
              <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
              Posted {formatJobPostedDate(job.postedAt)}
            </li>
          </ul>
          <div className="mt-6">
            <Button asChild size="lg">
              <Link to={job.applyUrl}>Apply now</Link>
            </Button>
          </div>
        </header>

        <div
          className="prose dark:prose-invert mt-10 max-w-none prose-headings:tracking-tight prose-headings:text-foreground prose-p:text-foreground prose-li:text-foreground prose-strong:text-foreground prose-a:text-primary prose-li:my-1"
          dangerouslySetInnerHTML={{ __html: job.descriptionHtml }}
        />

        <div className="mt-10 rounded-lg border border-border bg-secondary/30 p-6">
          <h2 className="text-lg font-semibold">Ready to apply?</h2>
          <p className="mt-2 text-muted-foreground">
            Send us your details and mention the role title — our team will be in touch.
          </p>
          <Button asChild className="mt-4" size="lg">
            <Link to={job.applyUrl}>Apply for this role</Link>
          </Button>
        </div>
      </article>
    </PublicLayout>
  );
}
