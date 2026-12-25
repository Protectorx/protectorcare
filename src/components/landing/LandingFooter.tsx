import { Shield } from "lucide-react";
import { Link } from "react-router-dom";

export function LandingFooter() {
  return (
    <footer className="border-t bg-card">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-12">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-8">
          <div className="col-span-2 md:col-span-1">
            <div className="flex items-center gap-2 mb-4">
              <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
                <Shield className="h-4 w-4 text-primary-foreground" />
              </div>
              <span className="font-bold text-foreground">ProtectorCare</span>
            </div>
            <p className="text-sm text-muted-foreground leading-relaxed">
              Structured, reliable NDIS & Aged Care support — with full visibility.
            </p>
          </div>
          <div>
            <h4 className="text-sm font-semibold text-foreground mb-3">Platform</h4>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li><a href="#how-it-works" className="hover:text-foreground transition-colors">How It Works</a></li>
              <li><Link to="/software/pricing" className="hover:text-foreground transition-colors">Pricing</Link></li>
              
            </ul>
          </div>
          <div>
            <h4 className="text-sm font-semibold text-foreground mb-3">Portals</h4>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li><Link to="/family" className="hover:text-foreground transition-colors">Family Portal</Link></li>
            </ul>
          </div>
          <div>
            <h4 className="text-sm font-semibold text-foreground mb-3">Legal</h4>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li><Link to="/terms" className="hover:text-foreground transition-colors">Terms of Service</Link></li>
              <li><Link to="/privacy" className="hover:text-foreground transition-colors">Privacy Policy</Link></li>
              <li><Link to="/compliance-docs" className="hover:text-foreground transition-colors">Compliance Docs</Link></li>
              <li><Link to="/auditor" className="hover:text-foreground transition-colors">Auditor Portal</Link></li>
            </ul>
          </div>
          <div>
            <h4 className="text-sm font-semibold text-foreground mb-3">Speak up</h4>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li><Link to="/feedback" className="hover:text-foreground transition-colors">Feedback &amp; compliments</Link></li>
              <li><Link to="/complaints" className="hover:text-foreground transition-colors">Make a complaint</Link></li>
              <li><Link to="/incidents" className="hover:text-foreground transition-colors">Report an incident</Link></li>
              <li><Link to="/whistleblower" className="hover:text-foreground transition-colors">Whistleblower disclosure</Link></li>
            </ul>
          </div>
        </div>
        <div className="mt-10 pt-6 border-t text-center text-xs text-muted-foreground">
          © {new Date().getFullYear()} Protector &amp; Care Advocacy Services Pty Ltd (ProtectorCare). All rights reserved.
        </div>
      </div>
    </footer>
  );
}
