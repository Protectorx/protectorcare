/**
 * Cross-Module Automation Registry
 * 
 * Complete chain map:
 * 
 * ── SALES ──
 * Sales Order (stock shortfall) → Purchase Order
 * POS Sale → Inventory (stock deduction)
 * POS Session Close → Finance (revenue invoice)
 * eCommerce Order → Sales Order + CRM Contact
 * Subscriptions (churn) → CRM Deal
 * Rental Dispatch/Return → Inventory (stock movements)
 * 
 * ── SUPPLY CHAIN ──
 * Sales Order Confirmed → Inventory (stock out) → Finance (invoice)
 * Purchase Order Received → Inventory (stock in) → Finance (vendor bill)
 * Manufacturing Order Completed → Inventory (produced goods in, materials out)
 * Manufacturing (material shortage) → Purchase Order
 * PLM (ECO approved) → BOM update → Manufacturing notification
 * Maintenance → Purchase (auto-order parts)
 * Maintenance → Inventory (parts used)
 * Quality Check Failed → Manufacturing (project task)
 * 
 * ── HUMAN RESOURCES ──
 * Recruitment (hired) → HR Employee
 * Referrals → Recruitment (applicant)
 * Attendance → Payroll Run → Finance (wage/tax/super bills)
 * Time Off → Attendance (leave log)
 * Time Off → Payroll (leave hours calc)
 * Appraisals → HR (training log)
 * eLearning → HR (course completion)
 * Fleet costs → Finance (expense entry)
 * 
 * ── SERVICES ──
 * Field Service → Finance (invoice)
 * Helpdesk → Projects (task)
 * Projects (completed) → Finance (final invoice)
 * Client Shift (completed) → Finance (invoice)
 * Repairs → Finance (invoice)
 * Rental → Finance (invoice)
 * Timesheets → Finance (invoice)
 * Expenses → Finance (bill)
 * 
 * ── MARKETING ──
 * Appointments → CRM (deal/activity)
 * Events → CRM (deal)
 * Live Chat → CRM (contact)
 * Surveys → CRM (activity)
 * Email Marketing (engagement) → CRM (activity)
 * SMS Marketing (reply) → CRM (activity)
 * Social Marketing (lead) → CRM (deal + contact)
 * 
 * ── PRODUCTIVITY ──
 * IoT (sensor breach) → Maintenance (request)
 * Fleet → Maintenance (request)
 * Approvals → Source Module (dispatch)
 * Workflows → Any Module (trigger-action engine)
 */

// ── Existing automations ──
export { onApplicantHired } from "./recruitment-hr";
export { onExpenseApproved } from "./expenses-finance";
export { generateInvoicesFromTimesheets } from "./timesheets-finance";
export { generateSubscriptionInvoices } from "./subscriptions-finance";
export { onBookingCreated } from "./bookings-crm";
export { onTicketEscalated } from "./helpdesk-projects";
export { onSalesOrderConfirmed } from "./sales-inventory";
export { onDealWon } from "@/lib/cross-module-automation";
export { generatePayrollFromAttendance, sendInvoiceToClient } from "@/lib/cross-module-automation";
export { onManufacturingOrderCompleted } from "./manufacturing-inventory";
export { onRentalReturned } from "./rental-finance";
export { onRepairCompleted } from "./repairs-finance";
export { onMaintenanceCompleted } from "./maintenance-inventory";
export { onQualityCheckFailed, onQualityAlertCreated } from "./quality-manufacturing";
export { onEventRegistration } from "./events-crm";
export { onCourseCompleted } from "./elearning-hr";
export { onFleetMaintenanceCost } from "./fleet-maintenance";
export { onFieldTaskCompleted } from "./fieldservice-finance";
export { onAppraisalCompleted } from "./appraisals-hr";
export { onLeaveApproved } from "./timeoff-attendance";
export { onApprovalDecision } from "./approvals-dispatch";
export { onChatSessionEnded } from "./livechat-crm";
export { onSurveyCompleted } from "./surveys-crm";
export { onPurchaseOrderReceived } from "./purchase-inventory";
export { generatePayrollRun } from "./attendance-payroll";
export { onPayrollApproved } from "./payroll-finance";
export { onPosSessionClosed } from "./pos-finance";
export { onMaintenanceNeedsParts } from "./maintenance-purchase";
export { getLeaveHoursForPeriod } from "./timeoff-payroll";

// ── New cross-module chains ──

// Sales
export { onSalesOrderStockShortfall } from "./sales-purchase";
export { onPosSaleRecorded } from "./pos-inventory";
export { onEcommerceOrderPlaced } from "./ecommerce-sales";
export { onSubscriptionChurnRisk } from "./subscriptions-crm";
export { onRentalDispatched, onRentalReturned as onRentalReturnedStock } from "./rental-inventory";

// Supply Chain
export { onManufacturingMaterialShortage } from "./manufacturing-purchase";
export { onEngineeringChangeApproved } from "./plm-manufacturing";

// Human Resources
export { onReferralSubmitted } from "./referrals-recruitment";
export { onFleetCostRecorded } from "./fleet-finance";

// Services
export { onProjectCompleted } from "./projects-finance";
export { onClientShiftCompleted } from "./clientmgmt-finance";
export { onAgedCareShiftCompleted } from "./agedcare-finance";
export { createAgedCareServiceRecord, approveServiceRecord } from "./agedcare-service-record";

// Marketing
export { onCampaignEngagement } from "./emailmarketing-crm";
export { onSmsReplyReceived } from "./smsmarketing-crm";
export { onSocialLeadCaptured } from "./socialmarketing-crm";

// Productivity
export { onSensorThresholdBreach } from "./iot-maintenance";

// ── Care-specific automation chains ──
export { onClientCreated } from "./client-onboard";
export { onIncidentLogged } from "./incident-lifecycle";
export { onShiftCompletedNotifyFamily } from "./shift-family-notify";
