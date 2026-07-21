import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { OnboardingReviewDrawer } from "@/components/hr/OnboardingReviewDrawer";
import { ClipboardCheck, Inbox, CheckCircle2, XCircle } from "lucide-react";
import { format } from "date-fns";
import { dbUntyped } from "@/integrations/supabase/db";

const SELECT_FIELDS =
  "id, full_name, email, phone, address, bank_bsb, bank_account_number_mask, bank_account_name, super_fund_name, super_member_number_mask, super_usi_mask, emergency_contact_name, emergency_contact_phone, emergency_contact_relationship, onboarding_status, onboarding_submitted_at, onboarding_approved_at";

type StatusTab = "submitted" | "approved" | "rejected";

export default function OnboardingApprovals() {
  const { tenantId } = useAuth();
  const [tab, setTab] = useState<StatusTab>("submitted");
  const [selected, setSelected] = useState<any | null>(null);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["onboarding_approvals", tenantId, tab],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("employees")
        .select(SELECT_FIELDS)
        .eq("tenant_id", tenantId)
        .eq("onboarding_status", tab)
        .is("deleted_at", null)
        .order("onboarding_submitted_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as any[];
    },
    enabled: !!tenantId,
  });

  const completeness = (e: any) => {
    const checks = [
      !!e.bank_account_number_mask,
      !!e.bank_bsb,
      !!e.super_fund_name,
      !!e.super_member_number_mask,
      !!e.emergency_contact_name,
      !!e.emergency_contact_phone,
    ];
    const done = checks.filter(Boolean).length;
    return { done, total: checks.length };
  };

  return (
    <div className="container mx-auto p-4 md:p-6 space-y-4 max-w-6xl">
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-md bg-primary/10 flex items-center justify-center">
          <ClipboardCheck className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h1 className="text-2xl font-semibold">Onboarding Approvals</h1>
          <p className="text-sm text-muted-foreground">
            Review and approve worker self-submitted onboarding details before activating their account.
          </p>
        </div>
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as StatusTab)}>
        <TabsList>
          <TabsTrigger value="submitted" className="gap-2">
            <Inbox className="h-4 w-4" /> Pending
          </TabsTrigger>
          <TabsTrigger value="approved" className="gap-2">
            <CheckCircle2 className="h-4 w-4" /> Approved
          </TabsTrigger>
          <TabsTrigger value="rejected" className="gap-2">
            <XCircle className="h-4 w-4" /> Changes requested
          </TabsTrigger>
        </TabsList>

        <TabsContent value={tab} className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base capitalize">
                {tab === "submitted" ? "Awaiting review" : tab}
              </CardTitle>
              <CardDescription>
                {rows.length} worker{rows.length === 1 ? "" : "s"}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              {isLoading ? (
                <div className="py-12 text-center text-muted-foreground text-sm">Loading…</div>
              ) : rows.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground text-sm">
                  No submissions in this category.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Worker</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>Submitted</TableHead>
                      <TableHead>Completeness</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((e) => {
                      const c = completeness(e);
                      const ok = c.done === c.total;
                      return (
                        <TableRow key={e.id} className="cursor-pointer" onClick={() => setSelected(e)}>
                          <TableCell className="font-medium">{e.full_name || "—"}</TableCell>
                          <TableCell className="text-muted-foreground text-sm">{e.email || "—"}</TableCell>
                          <TableCell className="text-sm">
                            {e.onboarding_submitted_at
                              ? format(new Date(e.onboarding_submitted_at), "dd MMM yyyy HH:mm")
                              : "—"}
                          </TableCell>
                          <TableCell>
                            <Badge variant={ok ? "default" : "secondary"}>
                              {c.done}/{c.total} fields
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button variant="ghost" size="sm" onClick={(ev) => { ev.stopPropagation(); setSelected(e); }}>
                              Review
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <OnboardingReviewDrawer
        employee={selected}
        open={!!selected}
        onOpenChange={(o) => !o && setSelected(null)}
      />
    </div>
  );
}
