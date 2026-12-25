import { Package } from "lucide-react";
import { Link } from "react-router-dom";
import { TERMS_CHANGED_ON, TERMS_V2_EFFECTIVE_LABEL } from "@/lib/terms";

export default function TermsOfService() {
  return (
    <div className="min-h-screen bg-background">
      <nav className="border-b bg-background/80 backdrop-blur-lg">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 h-16 flex items-center">
          <Link to="/" className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
              <Package className="h-4 w-4 text-primary-foreground" />
            </div>
            <span className="font-bold text-lg text-foreground">ProtectorCare</span>
          </Link>
        </div>
      </nav>

      <main className="mx-auto max-w-3xl px-4 sm:px-6 py-12">
        <h1 className="text-3xl font-bold text-foreground mb-2">Terms of Service</h1>
        <p className="text-sm text-muted-foreground mb-4">Last updated: {TERMS_CHANGED_ON}</p>
        <div className="mb-8 rounded-md border border-border bg-muted/40 p-4 text-sm text-foreground" data-testid="terms-change-notice">
          <p className="font-semibold">What changed on {TERMS_CHANGED_ON}</p>
          <p className="mt-1 text-muted-foreground">
            A new <a href="#intellectual-property" className="underline">section 6</a> on intellectual property, copying,
            scraping and reverse engineering; the sections after it are renumbered. If you accepted an earlier version of
            these terms, section 6 applies to you from {TERMS_V2_EFFECTIVE_LABEL}, at least 30 days after we tell you about
            it (section 11). If you sign up from {TERMS_CHANGED_ON}, it applies from sign-up.
          </p>
        </div>

        <div className="prose prose-sm dark:prose-invert max-w-none prose-headings:text-foreground prose-p:text-foreground prose-li:text-foreground prose-strong:text-foreground text-foreground space-y-6">
          <section>
            <h2 className="text-xl font-semibold mb-3">1. Acceptance of Terms</h2>
            <p className="text-muted-foreground leading-relaxed">
              By accessing or using ProtectorCare ("the Service"), you agree to be bound by these Terms of Service. If you do not agree to these terms, you may not use the Service. These terms apply to all users, including administrators, employees, and viewers.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">2. Account Registration</h2>
            <p className="text-muted-foreground leading-relaxed">
              You must provide accurate and complete information when creating an account. You are responsible for maintaining the security of your account credentials and for all activities that occur under your account. You must notify us immediately of any unauthorized use.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">3. Service Description</h2>
            <p className="text-muted-foreground leading-relaxed">
              ProtectorCare provides a care operations management platform for NDIS and aged care providers, including compliance enforcement, shift management, rostering, invoicing, payroll, and client management. Features and pricing vary by subscription plan. Current plan tiers — Starter, Growth, Multi-Segment, and Enterprise — are listed at https://prtcas.com.au/pricing.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">4. Subscription & Billing</h2>
            <p className="text-muted-foreground leading-relaxed">
              Paid plans are billed monthly or annually as selected. You authorize us to charge your payment method on a recurring basis. You may cancel at any time; cancellation takes effect at the end of the current billing period. Refunds are provided at our discretion.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">5. Acceptable Use</h2>
            <p className="text-muted-foreground leading-relaxed">
              You agree not to: (a) use the Service for any unlawful purpose; (b) attempt to gain unauthorized access to the Service; (c) interfere with the proper working of the Service; (d) upload malicious code; (e) use the Service to store or transmit content that infringes any third party's intellectual property rights.
            </p>
          </section>

          {/* Board task LEG1 (24 Dec 2026, the owner's go-ahead): existing customers get section 11's 30 days' notice
              (src/lib/terms.ts, TermsUpdateNotice); new sign-ups accept it at once. */}
          <section id="intellectual-property">
            <h2 className="text-xl font-semibold mb-3">6. Intellectual Property, Copying, Scraping and Reverse Engineering</h2>
            <p className="text-muted-foreground leading-relaxed">
              The Service, including its software, source code, design, databases, text, graphics and documentation, is owned by Protector &amp; Care Advocacy Services Pty Ltd (ABN 67 679 017 488) or its licensors and is protected by copyright and other intellectual property laws. Apart from your own data (section 7), nothing in these terms transfers any of those rights to you. We grant you a limited, non-exclusive, non-transferable right to use the Service for your organisation's own operations during your subscription, in line with these terms.
            </p>
            <p className="text-muted-foreground leading-relaxed mt-3">You must not, and must not allow or help anyone else to:</p>
            <ul className="list-disc pl-6 text-muted-foreground leading-relaxed space-y-1 mt-2">
              <li>(a) copy, reproduce, republish, modify, translate, sell, sublicense or create derivative works of any part of the Service, other than your own data;</li>
              <li>(b) scrape, crawl, harvest or data-mine the Service, or access it with bots, scripts or other automated means, except through the interfaces and API keys we provide and in line with their documentation;</li>
              <li>(c) reverse engineer, decompile or disassemble the Service, or otherwise try to work out its source code, algorithms or structure, except to the extent a law that cannot be excluded by agreement expressly allows it;</li>
              <li>(d) frame or mirror the Service or copy its look and feel, or use the Service, or anything obtained from it, to build or train a competing product or service (including a machine-learning model) or to benchmark the Service for a competitor;</li>
              <li>(e) remove, hide or change any copyright, trade mark or other proprietary notice; or</li>
              <li>(f) get around or interfere with any security, access control, rate limit or other technical measure that protects the Service.</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-3">
              If you breach this section we may suspend or terminate your access under section 10, in addition to any other rights we have.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">7. Data Ownership</h2>
            <p className="text-muted-foreground leading-relaxed">
              You retain all rights to the data you upload to the Service. We do not claim ownership of your content. You grant us a limited license to process your data solely to provide the Service. You can export or delete your data at any time.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">8. Service Availability</h2>
            <p className="text-muted-foreground leading-relaxed">
              We strive for 99.9% uptime but do not guarantee uninterrupted access. We may perform scheduled maintenance with advance notice. Enterprise plan customers receive SLA guarantees as specified in their service agreement.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">9. Limitation of Liability</h2>
            <p className="text-muted-foreground leading-relaxed">
              To the maximum extent permitted by law, ProtectorCare shall not be liable for any indirect, incidental, special, or consequential damages arising from your use of the Service. Our total liability shall not exceed the amount you paid in the 12 months preceding the claim.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">10. Termination</h2>
            <p className="text-muted-foreground leading-relaxed">
              We may suspend or terminate your access if you violate these terms. You may terminate your account at any time through account settings. Upon termination, your data will be retained for 30 days before permanent deletion.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">11. Changes to Terms</h2>
            <p className="text-muted-foreground leading-relaxed">
              We reserve the right to modify these terms at any time. Material changes will be communicated via email or in-app notification at least 30 days before taking effect. Continued use of the Service constitutes acceptance of modified terms.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">12. Contact</h2>
            <p className="text-muted-foreground leading-relaxed">
              For questions about these terms, contact us at legal@prtcas.com.au.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
