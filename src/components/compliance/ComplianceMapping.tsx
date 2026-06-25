import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CheckCircle2, Shield } from "lucide-react";

const NDIS_STANDARDS = [
  { id: "1", standard: "Rights & Responsibilities", requirement: "Participant rights respected and upheld", feature: "Consent tracking, Care plan goals, Client portal", status: "mapped" },
  { id: "2", standard: "Provider Governance", requirement: "Organisation governed & managed effectively", feature: "Audit logging, Role-based access, Tenant isolation", status: "mapped" },
  { id: "3", standard: "Provision of Supports", requirement: "Supports provided safely & competently", feature: "Shift Completion Wizard, Compliance checklists, Worker qualifications", status: "mapped" },
  { id: "4", standard: "Support Provision Environment", requirement: "Safe & clean service delivery", feature: "Environmental incident reporting, Pre-shift compliance checks", status: "mapped" },
  { id: "5", standard: "Rights & Responsibilities (Complaints)", requirement: "Complaints handling process", feature: "Incident lifecycle system, Escalation engine", status: "mapped" },
  { id: "6", standard: "Participant Documentation", requirement: "Complete, accurate records maintained", feature: "Shift notes (min 50 chars), Vague note detection, AI quality scoring", status: "mapped" },
  { id: "7", standard: "Risk Management", requirement: "Risks identified and managed", feature: "Risk assessment in arrival step, Immediate risks tracking", status: "mapped" },
  { id: "8", standard: "Incident Management", requirement: "Incidents recorded and managed", feature: "Incident reporting with categories, Mandatory resolution notes", status: "mapped" },
  { id: "9", standard: "Human Resource Management", requirement: "Workers are safe and competent", feature: "Carer skills tracking, SCHADS classification, Worker portal", status: "mapped" },
  { id: "10", standard: "Continuity of Supports", requirement: "Planned transitions and handovers", feature: "Handover notes enforcement, Consecutive shift detection", status: "mapped" },
];

const AGED_CARE_STANDARDS = [
  { id: "1", standard: "Consumer Dignity & Choice", requirement: "Dignity and autonomy supported", feature: "Care plan goals, Client condition tracking, Consent management", status: "mapped" },
  { id: "2", standard: "Ongoing Assessment & Planning", requirement: "Care assessed and planned", feature: "Care plans with AI extraction, Goals tracker, Budget management", status: "mapped" },
  { id: "3", standard: "Personal Care & Clinical Care", requirement: "Safe and effective care delivery", feature: "eMAR, Service delivery forms, Compliance checklists", status: "mapped" },
  { id: "4", standard: "Services & Supports for Daily Living", requirement: "Daily living supports provided", feature: "Service types (cleaning, meals, social support), Activity documentation", status: "mapped" },
  { id: "5", standard: "Organisation's Service Environment", requirement: "Safe and comfortable environment", feature: "Environmental checks, Geofencing, Pre-shift verification", status: "mapped" },
  { id: "6", standard: "Feedback & Complaints", requirement: "Feedback welcomed and acted on", feature: "Incident lifecycle, Family portal, Escalation system", status: "mapped" },
  { id: "7", standard: "Human Resources", requirement: "Qualified and supervised workforce", feature: "Skills management, Appraisals, SCHADS pay engine", status: "mapped" },
  { id: "8", standard: "Organisational Governance", requirement: "Accountable and transparent", feature: "Audit logs, Manager dashboard, Override tracking, Data retention", status: "mapped" },
];

const DATA_RETENTION_DEFAULTS = [
  { entity: "Shift compliance records", period: "7 years", regulation: "NDIS Practice Standard 6" },
  { entity: "Incident reports", period: "7 years", regulation: "NDIS Practice Standard 8" },
  { entity: "Care plans", period: "7 years", regulation: "Aged Care Act 1997" },
  { entity: "Financial records", period: "7 years", regulation: "ATO requirements" },
  { entity: "Employee records", period: "7 years after termination", regulation: "Fair Work Act" },
  { entity: "Consent records", period: "Duration of service + 7 years", regulation: "Privacy Act 1988" },
  { entity: "Audit logs", period: "Indefinite", regulation: "Best practice" },
];

export default function ComplianceMapping() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold flex items-center gap-2"><Shield className="h-5 w-5" /> Australian Compliance Mapping</h2>
        <p className="text-muted-foreground text-sm">How ProtectorCare maps to NDIS Practice Standards and Aged Care Quality Standards</p>
      </div>

      <Tabs defaultValue="ndis">
        <TabsList>
          <TabsTrigger value="ndis">NDIS Practice Standards</TabsTrigger>
          <TabsTrigger value="agedcare">Aged Care Quality Standards</TabsTrigger>
          <TabsTrigger value="retention">Data Retention</TabsTrigger>
        </TabsList>

        <TabsContent value="ndis">
          <Card>
            <CardHeader><CardTitle className="text-base">NDIS Practice Standards Mapping</CardTitle></CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[50px]">#</TableHead>
                    <TableHead>Standard</TableHead>
                    <TableHead>Requirement</TableHead>
                    <TableHead>Platform Feature</TableHead>
                    <TableHead className="w-[100px]">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {NDIS_STANDARDS.map(s => (
                    <TableRow key={s.id}>
                      <TableCell className="font-mono text-sm">{s.id}</TableCell>
                      <TableCell className="font-medium text-sm">{s.standard}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{s.requirement}</TableCell>
                      <TableCell className="text-sm">{s.feature}</TableCell>
                      <TableCell>
                        <Badge className="bg-success/10 text-success text-xs">
                          <CheckCircle2 className="h-3 w-3 mr-1" /> Mapped
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="agedcare">
          <Card>
            <CardHeader><CardTitle className="text-base">Aged Care Quality Standards Mapping</CardTitle></CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[50px]">#</TableHead>
                    <TableHead>Standard</TableHead>
                    <TableHead>Requirement</TableHead>
                    <TableHead>Platform Feature</TableHead>
                    <TableHead className="w-[100px]">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {AGED_CARE_STANDARDS.map(s => (
                    <TableRow key={s.id}>
                      <TableCell className="font-mono text-sm">{s.id}</TableCell>
                      <TableCell className="font-medium text-sm">{s.standard}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{s.requirement}</TableCell>
                      <TableCell className="text-sm">{s.feature}</TableCell>
                      <TableCell>
                        <Badge className="bg-success/10 text-success text-xs">
                          <CheckCircle2 className="h-3 w-3 mr-1" /> Mapped
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="retention">
          <Card>
            <CardHeader><CardTitle className="text-base">Data Retention Policy</CardTitle></CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Entity</TableHead>
                    <TableHead>Retention Period</TableHead>
                    <TableHead>Regulation</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {DATA_RETENTION_DEFAULTS.map(d => (
                    <TableRow key={d.entity}>
                      <TableCell className="font-medium text-sm">{d.entity}</TableCell>
                      <TableCell className="text-sm">{d.period}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{d.regulation}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
