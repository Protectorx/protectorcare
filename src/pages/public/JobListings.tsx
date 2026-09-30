import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Briefcase, Clock, Building2, ArrowRight } from "lucide-react";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  COMPANY_OVERVIEW,
  JOB_LISTINGS,
  jobListingsData,
  formatJobPostedDate,
  getJobDepartments,
} from "@/content/jobListings";

export default function JobListings() {
  const [query, setQuery] = useState("");
  const [department, setDepartment] = useState("all");
  const departments = useMemo(() => getJobDepartments(), []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return JOB_LISTINGS.filter((job) => {
      if (department !== "all" && job.department !== department) return false;
      if (!q) return true;
      const haystack = [
        job.title,
        job.department,
        job.employmentType,
        job.experienceLevel,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [query, department]);

  return (
    <PublicLayout>
      <Helmet>
        <title>Open roles — PRTCAS</title>
        <meta
          name="description"
          content="Browse current job openings at PRTCAS. Join a purpose-driven team delivering NDIS and aged care supports across Australia."
        />
      </Helmet>

      <div className="mx-auto max-w-5xl px-4 py-14">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Careers</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Open roles</h1>
        <p className="mt-4 max-w-3xl text-lg text-muted-foreground">{COMPANY_OVERVIEW}</p>

        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title or team…"
            aria-label="Search jobs"
            className="sm:max-w-md"
          />
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="sr-only">Filter by department</span>
            <select
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
              aria-label="Filter by department"
            >
              <option value="all">All departments</option>
              {departments.map((dep) => (
                <option key={dep} value={dep}>
                  {dep}
                </option>
              ))}
            </select>
          </label>
        </div>

        <p className="mt-4 text-sm text-muted-foreground">
          {filtered.length} {filtered.length === 1 ? "role" : "roles"} listed as of {formatJobPostedDate(jobListingsData.fetchedAt)}. A role may have been filled since — apply and we'll tell you.
        </p>

        <ul className="mt-6 space-y-4" aria-label="Job listings">
          {filtered.map((job) => (
            <li key={job.id}>
              <article className="rounded-lg border border-border bg-card p-5 shadow-sm transition-shadow hover:shadow-md">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-xl font-semibold tracking-tight">
                      <Link to={`/jobs/listings/${job.slug}`} className="hover:text-primary">
                        {job.title}
                      </Link>
                    </h2>
                    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground">
                      {job.department && (
                        <li className="inline-flex items-center gap-1.5">
                          <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                          {job.department}
                        </li>
                      )}
                      <li className="inline-flex items-center gap-1.5">
                        <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {job.employmentType} · {job.employmentTerm}
                      </li>
                      <li className="inline-flex items-center gap-1.5">
                        <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
                        Posted {formatJobPostedDate(job.postedAt)}
                      </li>
                    </ul>
                  </div>
                  <Button asChild className="shrink-0">
                    <Link to={`/jobs/listings/${job.slug}`}>
                      View role <ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" />
                    </Link>
                  </Button>
                </div>
              </article>
            </li>
          ))}
        </ul>

        {filtered.length === 0 && (
          <p className="mt-10 rounded-md border border-dashed border-border p-8 text-center text-muted-foreground">
            No roles match your search. Try clearing filters or check back soon.
          </p>
        )}

        <p className="mt-10 text-sm text-muted-foreground">
          Can&apos;t find the right fit?{" "}
          <Link to="/contact" className="font-medium text-primary underline">
            Contact us
          </Link>{" "}
          — we&apos;re always interested in hearing from talented people.
        </p>
      </div>
    </PublicLayout>
  );
}
