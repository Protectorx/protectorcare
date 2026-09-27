import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Award, Syringe, ShieldAlert, ClipboardCheck, ShieldOff } from "lucide-react";
import { Link } from "react-router-dom";
import { dbUntyped } from "@/integrations/supabase/db";
import { getModuleById } from "@/lib/modules";

/**
 * Childcare-specific compliance cards. Rendered only when
 * tenant has care.childcare capability. Reads the daily snapshot
 * from system_events with live fallback.
 */
export default function ChildcareComplianceCards() {
  const { tenantId } = useAuth();
  const { childcare } = useTenantCapabilities();

  const { data: snapshot } = useQuery({
    queryKey: ["cc_compliance_snapshot", tenantId],
    queryFn: async () => {
      // Try snapshot first
      const { data: snap, error } = await supabase
        .from("system_events")
        .select("payload,created_at")
        .eq("event_name", "childcare_compliance_snapshot")
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      if (snap && snap.length > 0) return snap[0].payload as any;
      // Live fallback
      const today = new Date().toISOString().slice(0, 10);
      const in90 = new Date(Date.now() + 90 * 86400_000).toISOString().slice(0, 10);
      const since30 = new Date(Date.now() - 30 * 86400_000).toISOString();
      const [quals, health, qips, overrides] = await Promise.all([
        dbUntyped.from("childcare_educator_qualifications").select("id", { count: "exact", head: true })
          .eq("status", "active").is("deleted_at", null).lte("expiry_date", in90).gte("expiry_date", today),
        dbUntyped.from("childcare_child_health_records").select("id", { count: "exact", head: true })
          .in("immunisation_status", ["overdue", "unknown"]),
        dbUntyped.from("childcare_qip_actions").select("id", { count: "exact", head: true })
          .is("deleted_at", null).lt("due_date", today).not("status", "in", "(complete,cancelled)"),
        dbUntyped.from("childcare_rostering_overrides").select("id", { count: "exact", head: true })
          .gte("created_at", since30),
      ]);
      return {
        qualifications_expiring: quals.count ?? 0,
        immunisations_overdue: health.count ?? 0,
        action_plans_expiring: 0,
        qip_actions_overdue: qips.count ?? 0,
        rostering_overrides_30d: overrides.count ?? 0,
      };
    },
    enabled: !!tenantId && childcare,
  });

  if (!childcare) return null;

  // The childcare workspace (/childcare) isn't open yet — cards that would link there show figures only.
  const childcareOpen = getModuleById("childcare")?.status !== "coming_soon";
  const cards = [
    { label: "Educator quals expiring (90d)", value: snapshot?.qualifications_expiring ?? 0,
      icon: Award, link: "/settings/educator-qualifications" },
    { label: "Children with overdue immunisations", value: snapshot?.immunisations_overdue ?? 0,
      icon: Syringe, link: "/childcare" },
    { label: "Action plans expiring (90d)", value: snapshot?.action_plans_expiring ?? 0,
      icon: ShieldAlert, link: "/childcare" },
    { label: "QIP actions overdue", value: snapshot?.qip_actions_overdue ?? 0,
      icon: ClipboardCheck, link: "/childcare" },
    { label: "Rostering overrides (30d)", value: snapshot?.rostering_overrides_30d ?? 0,
      icon: ShieldOff, link: "/childcare" },
  ];

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Childcare Compliance</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          {cards.map((c) => {
            const body = (
              <Card className={c.link === "/childcare" && !childcareOpen ? "border" : "border hover:border-primary transition-colors"}>
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <c.icon className="h-5 w-5 text-muted-foreground" />
                    <span className="text-2xl font-bold">{c.value}</span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-2">{c.label}</p>
                </CardContent>
              </Card>
            );
            return c.link === "/childcare" && !childcareOpen
              ? <div key={c.label}>{body}</div>
              : <Link to={c.link} key={c.label}>{body}</Link>;
          })}
        </div>
      </CardContent>
    </Card>
  );
}
