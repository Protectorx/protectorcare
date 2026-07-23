import raw from "./jobListings.json";

export interface JobListing {
  id: string;
  slug: string;
  title: string;
  department: string | null;
  employmentType: string;
  employmentTerm: string;
  experienceLevel: string;
  workplaceType: string;
  postedAt: string;
  descriptionHtml: string;
  applyUrl: string;
}

export interface JobListingsData {
  fetchedAt: string;
  companyOverview: string;
  jobCount: number;
  jobs: JobListing[];
}

export const jobListingsData = raw as JobListingsData;
export const JOB_LISTINGS = jobListingsData.jobs;
export const COMPANY_OVERVIEW = jobListingsData.companyOverview;

export function getJobBySlug(slug: string): JobListing | undefined {
  return JOB_LISTINGS.find((job) => job.slug === slug);
}

export function getJobDepartments(): string[] {
  const departments = new Set<string>();
  for (const job of JOB_LISTINGS) {
    if (job.department) departments.add(job.department);
  }
  return [...departments].sort((a, b) => a.localeCompare(b));
}

export function formatJobPostedDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
