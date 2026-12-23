import { useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Menu, X, Phone, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Public marketing site shell for the PRTCAS NDIS website.
 * WCAG 2.1 AA: skip link, one <main> landmark, keyboard-operable nav, visible focus,
 * real text (no baked-in image text), ≥44px touch targets.
 */

const SERVICES = [
  { to: "/services/support-coordination", label: "Support Coordination" },
  { to: "/services/plan-management", label: "Plan Management" },
  { to: "/services/self-managed-support", label: "Self-Managed Support" },
];
const NDIS = [
  { to: "/ndis/getting-started", label: "Getting Started" },
  { to: "/ndis/plan-management-types", label: "Plan Management Types" },
  { to: "/ndis/support-categories", label: "Support Categories" },
  { to: "/ndis/plan-budget-calculator", label: "Plan Budget Calculator" },
  { to: "/ndis/price-search", label: "NDIS Price Search" },
  { to: "/ndis/reviews-and-reassessments", label: "Reviews & Reassessments" },
  { to: "/faqs", label: "FAQs" },
];
// Cornerstone guides from the Knowledge Hub — surfaced in the footer for discovery + internal linking.
const GUIDES = [
  { to: "/knowledge/getting-started-with-the-ndis", label: "Getting started with the NDIS" },
  { to: "/knowledge/ndis-plan-management-vs-self-vs-agency-managed", label: "Plan-managed vs self vs agency" },
  { to: "/knowledge/what-does-an-ndis-support-coordinator-do", label: "What a support coordinator does" },
  { to: "/knowledge/ndis-core-capacity-capital-supports-explained", label: "Core, Capacity & Capital budgets" },
  { to: "/knowledge/how-to-choose-an-ndis-provider", label: "How to choose a provider" },
  { to: "/knowledge", label: "All guides →" },
];
const TOP = [
  { to: "/about-us", label: "About" },
  { to: "/pricing", label: "Pricing" },
  { to: "/knowledge", label: "Knowledge Hub" },
  { to: "/events", label: "Events" },
  { to: "/contact", label: "Contact" },
];
// Footer-only link groups (kept out of the top nav to avoid crowding).
const PARTICIPANTS = [
  { to: "/participants-hub", label: "Participants Hub" },
  { to: "/reimbursement", label: "Request a reimbursement" },
  { to: "/bills", label: "Bills & invoices" },
  { to: "/submit-a-provider", label: "Submit a provider" },
  { to: "/plan-review", label: "Plan review support" },
  { to: "/incidents", label: "Report an incident" },
  { to: "/feedback", label: "Feedback" },
];
const PROVIDERS_COMPANY = [
  { to: "/about-us", label: "About us" },
  { to: "/our-team", label: "Our team" },
  { to: "/our-partners", label: "Our partners" },
  { to: "/provider-resources", label: "Provider resources" },
  { to: "/provider-invoice", label: "Submit an invoice" },
  { to: "/careers", label: "Careers" },
  { to: "/events", label: "Events" },
  { to: "/refer", label: "Refer a participant" },
];
const LEGAL = [
  { to: "/conflict-of-interest", label: "Conflict of Interest" },
  { to: "/privacy", label: "Privacy" },
  { to: "/privacy-complaints", label: "Privacy complaints" },
  { to: "/terms-and-conditions", label: "Terms" },
  { to: "/complaints", label: "Complaints" },
  { to: "/whistleblower", label: "Whistleblower" },
  { to: "/contact", label: "Contact" },
];

function DesktopDropdown({ label, items }: { label: string; items: { to: string; label: string }[] }) {
  return (
    <div className="relative group">
      <button className="inline-flex items-center gap-1 px-3 py-2 text-sm font-medium text-foreground/80 hover:text-foreground rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {label} <ChevronDown className="h-4 w-4" aria-hidden="true" />
      </button>
      <div className="absolute left-0 top-full z-20 hidden min-w-56 rounded-md border border-border bg-card p-1 shadow-lg group-hover:block group-focus-within:block">
        {items.map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            className="block rounded px-3 py-2 text-sm text-foreground/80 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {i.label}
          </NavLink>
        ))}
      </div>
    </div>
  );
}

export function PublicLayout({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 print:hidden border-b border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <Link to="/" className="flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="flex h-9 w-9 items-center justify-center rounded-md bg-primary font-bold text-primary-foreground">P&amp;C</span>
            <span className="text-sm font-semibold leading-tight">
              Protector &amp; Care<span className="block text-xs font-normal text-muted-foreground">NDIS plan management &amp; coordination</span>
            </span>
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
            <DesktopDropdown label="Services" items={SERVICES} />
            <DesktopDropdown label="NDIS" items={NDIS} />
            {TOP.map((i) => (
              <NavLink
                key={i.to}
                to={i.to}
                className={({ isActive }) =>
                  `px-3 py-2 text-sm font-medium rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isActive ? "text-primary" : "text-foreground/80 hover:text-foreground"
                  }`
                }
              >
                {i.label}
              </NavLink>
            ))}
          </nav>

          <div className="hidden items-center gap-2 lg:flex">
            {/* Audit fix: /join (plan manager / support coordinator / provider self-registration)
                was linked from nowhere — three personas had no discoverable way in. */}
            <Button asChild variant="ghost" size="sm"><Link to="/join">Partner with us</Link></Button>
            <Button asChild variant="ghost" size="sm"><Link to="/login">Sign in</Link></Button>
            <Button asChild size="sm"><Link to="/refer">Refer a participant</Link></Button>
          </div>

          <button
            className="inline-flex h-11 w-11 items-center justify-center rounded-md lg:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
          </button>
        </div>

        {open && (
          <nav aria-label="Mobile" className="border-t border-border bg-card px-4 py-3 lg:hidden">
            <MobileGroup label="Services" items={SERVICES} onNavigate={() => setOpen(false)} />
            <MobileGroup label="NDIS" items={NDIS} onNavigate={() => setOpen(false)} />
            {TOP.map((i) => (
              <NavLink key={i.to} to={i.to} onClick={() => setOpen(false)} className="block rounded px-3 py-3 text-sm font-medium hover:bg-secondary">
                {i.label}
              </NavLink>
            ))}
            <div className="mt-3 flex gap-2">
              <Button asChild variant="outline" className="flex-1"><Link to="/join" onClick={() => setOpen(false)}>Partner with us</Link></Button>
              <Button asChild variant="outline" className="flex-1"><Link to="/login" onClick={() => setOpen(false)}>Sign in</Link></Button>
              <Button asChild className="flex-1"><Link to="/refer" onClick={() => setOpen(false)}>Refer</Link></Button>
            </div>
          </nav>
        )}
      </header>

      <main id="main" tabIndex={-1} className="flex-1 focus:outline-none" key={pathname}>
        {children}
      </main>

      <footer className="border-t border-border bg-secondary/40 print:hidden">
        <div className="mx-auto max-w-6xl px-4 py-10">
          <div className="mb-10 max-w-2xl">
            <p className="text-sm font-semibold text-foreground">Protector &amp; Care Advocacy Services Pty Ltd</p>
            <p className="mt-1 text-xs text-foreground/70">ABN 67 679 017 488 · Registered NDIS provider</p>
            <p className="mt-3 text-sm leading-relaxed text-foreground/80">Plan management and support coordination across Australia — fair, transparent and participant-first. Our payment engine is deliberately neutral about who provides your supports, so your choice stays yours.</p>
            <p className="mt-3 text-sm text-foreground/80">
              General enquiries: <a className="font-medium text-primary underline hover:no-underline" href="mailto:hello@prtcas.com.au">hello@prtcas.com.au</a>
            </p>
          </div>
          <div className="grid gap-x-8 gap-y-10 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
            <FooterCol title="Services" links={SERVICES} />
            <FooterCol title="NDIS" links={NDIS} />
            <FooterCol title="Guides" links={GUIDES} />
            <FooterCol title="Participants" links={PARTICIPANTS} />
            <FooterCol title="Providers & company" links={PROVIDERS_COMPANY} />
            <FooterCol title="Legal & governance" links={LEGAL} />
          </div>
          <div className="mt-10 flex flex-col gap-3 border-t border-border pt-6 text-xs text-foreground/70 sm:flex-row sm:items-center sm:justify-between">
            <p>© {new Date().getFullYear()} Protector &amp; Care Advocacy Services Pty Ltd. All rights reserved.</p>
            <p className="inline-flex items-center gap-1.5">
              <Phone className="h-3.5 w-3.5" aria-hidden="true" />
              NDIS Commission complaints: <a className="font-medium text-primary underline hover:no-underline" href="tel:1800035544">1800 035 544</a>
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}

function MobileGroup({ label, items, onNavigate }: { label: string; items: { to: string; label: string }[]; onNavigate: () => void }) {
  return (
    <div className="py-1">
      <p className="px-3 pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} onClick={onNavigate} className="block rounded px-3 py-3 text-sm hover:bg-secondary">
          {i.label}
        </NavLink>
      ))}
    </div>
  );
}

function FooterCol({ title, links }: { title: string; links: { to: string; label: string }[] }) {
  return (
    <div>
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <ul className="mt-3 space-y-2.5">
        {links.map((l) => (
          <li key={l.to}>
            <Link to={l.to} className="text-sm text-foreground/85 hover:text-primary hover:underline">{l.label}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
