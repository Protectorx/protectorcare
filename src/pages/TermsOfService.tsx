import { Package } from "lucide-react";
import { Link } from "react-router-dom";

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
        <p className="text-sm text-muted-foreground mb-8">Last updated: March 8, 2026</p>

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

          <section>
            <h2 className="text-xl font-semibold mb-3">6. Data Ownership</h2>
            <p className="text-muted-foreground leading-relaxed">
              You retain all rights to the data you upload to the Service. We do not claim ownership of your content. You grant us a limited license to process your data solely to provide the Service. You can export or delete your data at any time.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">7. Service Availability</h2>
            <p className="text-muted-foreground leading-relaxed">
              We strive for 99.9% uptime but do not guarantee uninterrupted access. We may perform scheduled maintenance with advance notice. Enterprise plan customers receive SLA guarantees as specified in their service agreement.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">8. Limitation of Liability</h2>
            <p className="text-muted-foreground leading-relaxed">
              To the maximum extent permitted by law, ProtectorCare shall not be liable for any indirect, incidental, special, or consequential damages arising from your use of the Service. Our total liability shall not exceed the amount you paid in the 12 months preceding the claim.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">9. Termination</h2>
            <p className="text-muted-foreground leading-relaxed">
              We may suspend or terminate your access if you violate these terms. You may terminate your account at any time through account settings. Upon termination, your data will be retained for 30 days before permanent deletion.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">10. Changes to Terms</h2>
            <p className="text-muted-foreground leading-relaxed">
              We reserve the right to modify these terms at any time. Material changes will be communicated via email or in-app notification at least 30 days before taking effect. Continued use of the Service constitutes acceptance of modified terms.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-3">11. Contact</h2>
            <p className="text-muted-foreground leading-relaxed">
              For questions about these terms, contact us at legal@prtcas.com.au.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
