import { registerAutomation } from "@/lib/automation-registry";

/**
 * ALL AUTOMATION REGISTRATIONS
 * 
 * This file wires every existing automation handler into the central
 * event-driven registry. Each automation is triggered automatically
 * when its trigger_event is emitted via the event bus.
 * 
 * No manual invocation needed — everything flows through:
 *   event → runAutomations() → handler → downstream effects
 */

// ═══════════════════════════════════════════════════════════════
// CARE-SPECIFIC CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "client_onboard",
  trigger_event: "client_created",
  module_source: "client_management",
  module_target: "compliance",
  description: "Auto-create compliance checklists and assessment notes for new clients",
  handler: async (tenantId, userId, payload) => {
    const { onClientCreated } = await import("@/lib/automations/client-onboard");
    await onClientCreated(tenantId, userId, {
      id: payload.id as string,
      name: (payload.name || payload.client_name || "") as string,
    });
  },
});

registerAutomation({
  key: "shift_to_ndis_invoice",
  trigger_event: "shift_completed",
  module_source: "client_management",
  module_target: "finance",
  description: "Auto-create NDIS invoice from completed care shift",
  handler: async (tenantId, userId, payload) => {
    const segment = payload.segment as string;
    if (segment === "aged_care") return; // handled by aged_care chain
    const { onClientShiftCompleted } = await import("@/lib/automations/clientmgmt-finance");
    await onClientShiftCompleted(tenantId, userId, {
      id: payload.id as string || payload.shift_id as string,
      clientId: payload.client_id as string || payload.clientId as string,
      clientName: payload.client_name as string || payload.clientName as string || "",
      employeeId: payload.employee_id as string || payload.employeeId as string || "",
      workedHours: Number(payload.worked_hours || payload.workedHours || 0),
      hourlyRate: Number(payload.hourly_rate || payload.hourlyRate || 0),
      shiftDate: payload.shift_date as string || payload.shiftDate as string || "",
    });
  },
});

registerAutomation({
  key: "shift_to_hcp_invoice",
  trigger_event: "shift_completed",
  module_source: "client_management",
  module_target: "finance",
  description: "Auto-create HCP invoice from completed aged care shift",
  handler: async (tenantId, userId, payload) => {
    const segment = payload.segment as string;
    if (segment && segment !== "aged_care") return; // only aged_care
    const { onAgedCareShiftCompleted } = await import("@/lib/automations/agedcare-finance");
    await onAgedCareShiftCompleted(tenantId, userId, {
      id: payload.id as string || payload.shift_id as string,
      clientId: payload.client_id as string || payload.clientId as string,
      clientName: payload.client_name as string || payload.clientName as string || "",
      employeeId: payload.employee_id as string || payload.employeeId as string || "",
      workedHours: Number(payload.worked_hours || payload.workedHours || 0),
      hourlyRate: Number(payload.hourly_rate || payload.hourlyRate || 0),
      shiftDate: payload.shift_date as string || payload.shiftDate as string || "",
    });
  },
});

registerAutomation({
  key: "shift_family_notify",
  trigger_event: "shift_completed",
  module_source: "client_management",
  module_target: "notifications",
  description: "Notify family members when a care shift is completed",
  handler: async (tenantId, userId, payload) => {
    const { onShiftCompletedNotifyFamily } = await import("@/lib/automations/shift-family-notify");
    await onShiftCompletedNotifyFamily(tenantId, userId, {
      id: payload.id as string || payload.shift_id as string,
      client_id: payload.client_id as string || payload.clientId as string,
      shift_date: payload.shift_date as string || payload.shiftDate as string || "",
      employee_name: payload.employee_name as string,
    });
  },
});

registerAutomation({
  key: "incident_lifecycle",
  trigger_event: "incident_logged",
  module_source: "compliance",
  module_target: "escalation",
  description: "Auto-escalate incidents, notify managers, and create follow-up tasks",
  handler: async (tenantId, userId, payload) => {
    const { onIncidentLogged } = await import("@/lib/automations/incident-lifecycle");
    await onIncidentLogged(tenantId, userId, {
      id: payload.id as string,
      title: payload.title as string || "",
      severity: payload.severity as string || "medium",
      client_id: payload.client_id as string || "",
      shift_id: payload.shift_id as string,
    });
  },
});

registerAutomation({
  key: "agedcare_service_record_create",
  trigger_event: "shift_completed",
  module_source: "client_management",
  module_target: "aged_care",
  description: "Auto-create aged care service record from completed shift",
  handler: async (tenantId, userId, payload) => {
    const segment = payload.segment as string;
    if (segment && segment !== "aged_care") return;
    const { createAgedCareServiceRecord } = await import("@/lib/automations/agedcare-service-record");
    await createAgedCareServiceRecord(tenantId, userId, {
      id: payload.id as string || payload.shift_id as string,
      clientId: payload.client_id as string || payload.clientId as string,
      clientName: payload.client_name as string || "",
      employeeId: payload.employee_id as string || "",
      workedHours: Number(payload.worked_hours || payload.workedHours || 0),
      hourlyRate: Number(payload.hourly_rate || payload.hourlyRate || 0),
      shiftDate: payload.shift_date as string || payload.shiftDate as string || "",
    });
  },
});

// ═══════════════════════════════════════════════════════════════
// HR & WORKFORCE CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "recruitment_to_employee",
  trigger_event: "applicant_hired",
  module_source: "recruitment",
  module_target: "hr",
  description: "Auto-create employee record when applicant is hired",
  handler: async (tenantId, userId, payload) => {
    const { onApplicantHired } = await import("@/lib/automations/recruitment-hr");
    await onApplicantHired(tenantId, userId, {
      id: payload.id as string,
      name: payload.name as string || "",
      email: payload.email as string | null,
      phone: payload.phone as string | null,
      job_position_id: payload.job_position_id as string | null,
    });
  },
});

registerAutomation({
  key: "referral_to_applicant",
  trigger_event: "referral_submitted",
  module_source: "referrals",
  module_target: "recruitment",
  description: "Auto-create applicant from referral submission",
  handler: async (tenantId, userId, payload) => {
    const { onReferralSubmitted } = await import("@/lib/automations/referrals-recruitment");
    await onReferralSubmitted(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "attendance_to_payroll",
  trigger_event: "payroll_generate_requested",
  module_source: "attendance",
  module_target: "payroll",
  description: "Generate payroll run from attendance records",
  handler: async (tenantId, userId, payload) => {
    const { generatePayrollRun } = await import("@/lib/automations/attendance-payroll");
    await generatePayrollRun(
      tenantId, userId,
      payload.period_start as string,
      payload.period_end as string,
      Number(payload.hourly_rate || 30),
    );
  },
});

registerAutomation({
  key: "payroll_to_finance",
  trigger_event: "payroll_approved",
  module_source: "payroll",
  module_target: "finance",
  description: "Auto-create wage, tax, and super bills when payroll is approved",
  handler: async (tenantId, userId, payload) => {
    const { onPayrollApproved } = await import("@/lib/automations/payroll-finance");
    await onPayrollApproved(tenantId, userId, {
      id: payload.id as string,
      run_number: payload.run_number as string || "",
      total_gross: Number(payload.total_gross || 0),
      total_tax: Number(payload.total_tax || 0),
      total_super: Number(payload.total_super || 0),
      total_net: Number(payload.total_net || 0),
      period_start: payload.period_start as string || "",
      period_end: payload.period_end as string || "",
    });
  },
});

registerAutomation({
  key: "leave_to_attendance",
  trigger_event: "leave_approved",
  module_source: "time_off",
  module_target: "attendance",
  description: "Log approved leave into attendance records",
  handler: async (tenantId, userId, payload) => {
    const { onLeaveApproved } = await import("@/lib/automations/timeoff-attendance");
    await onLeaveApproved(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "appraisal_to_hr",
  trigger_event: "appraisal_completed",
  module_source: "appraisals",
  module_target: "hr",
  description: "Log training recommendations from completed appraisals",
  handler: async (tenantId, userId, payload) => {
    const { onAppraisalCompleted } = await import("@/lib/automations/appraisals-hr");
    await onAppraisalCompleted(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "elearning_to_hr",
  trigger_event: "course_completed",
  module_source: "elearning",
  module_target: "hr",
  description: "Record course completions in HR training log",
  handler: async (tenantId, userId, payload) => {
    const { onCourseCompleted } = await import("@/lib/automations/elearning-hr");
    await onCourseCompleted(tenantId, userId, payload as any);
  },
});

// ═══════════════════════════════════════════════════════════════
// FINANCE & EXPENSES CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "expense_to_bill",
  trigger_event: "expense_approved",
  module_source: "expenses",
  module_target: "finance",
  description: "Auto-create vendor bill from approved expense",
  handler: async (tenantId, userId, payload) => {
    const { onExpenseApproved } = await import("@/lib/automations/expenses-finance");
    await onExpenseApproved(tenantId, userId, {
      id: payload.id as string,
      description: payload.description as string || "",
      amount: Number(payload.amount || 0),
      employee_id: payload.employee_id as string | null,
      category: payload.category as string || "general",
    });
  },
});

registerAutomation({
  key: "timesheets_to_invoice",
  trigger_event: "timesheet_approved",
  module_source: "timesheets",
  module_target: "finance",
  description: "Auto-generate invoices from approved timesheets",
  handler: async (tenantId, userId, payload) => {
    const { generateInvoicesFromTimesheets } = await import("@/lib/automations/timesheets-finance");
    const entryIds = (payload.entry_ids || []) as string[];
    await generateInvoicesFromTimesheets(tenantId, userId, entryIds);
  },
});

registerAutomation({
  key: "subscription_to_invoice",
  trigger_event: "subscription_renewal_due",
  module_source: "subscriptions",
  module_target: "finance",
  description: "Auto-generate invoices for subscription renewals",
  handler: async (tenantId, userId, payload) => {
    const { generateSubscriptionInvoices } = await import("@/lib/automations/subscriptions-finance");
    await generateSubscriptionInvoices(tenantId, userId);
  },
});

registerAutomation({
  key: "fleet_cost_to_finance",
  trigger_event: "fleet_cost_recorded",
  module_source: "fleet",
  module_target: "finance",
  description: "Record fleet costs as finance expense entries",
  handler: async (tenantId, userId, payload) => {
    const { onFleetCostRecorded } = await import("@/lib/automations/fleet-finance");
    await onFleetCostRecorded(tenantId, userId, payload as any);
  },
});

// ═══════════════════════════════════════════════════════════════
// SALES & CRM CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "deal_won_to_sales_order",
  trigger_event: "deal_won",
  module_source: "crm",
  module_target: "sales",
  description: "Auto-create sales order when a deal is won",
  handler: async (tenantId, userId, payload) => {
    const { onDealWon } = await import("@/lib/cross-module-automation");
    await onDealWon(tenantId, userId, {
      id: payload.id as string,
      title: payload.title as string || "",
      value: Number(payload.value || 0),
      partner_id: payload.partner_id as string | null,
    });
  },
});

registerAutomation({
  key: "sales_order_confirmed",
  trigger_event: "sales_order_confirmed",
  module_source: "sales",
  module_target: "inventory",
  description: "Create stock movements and invoice when sales order is confirmed",
  handler: async (tenantId, userId, payload) => {
    const { onSalesOrderConfirmed } = await import("@/lib/automations/sales-inventory");
    onSalesOrderConfirmed(tenantId, userId, {
      invoice_id: payload.invoice_id as string,
      invoice_number: payload.invoice_number as string,
      stock_movements_created: Number(payload.stock_movements_created || 0),
    }, payload.order_id as string || payload.id as string);
  },
});

registerAutomation({
  key: "sales_stock_shortfall",
  trigger_event: "sales_order_stock_shortfall",
  module_source: "sales",
  module_target: "purchase",
  description: "Auto-create purchase order when sales order reveals stock shortfall",
  handler: async (tenantId, userId, payload) => {
    const { onSalesOrderStockShortfall } = await import("@/lib/automations/sales-purchase");
    await onSalesOrderStockShortfall(
      tenantId, userId,
      payload.sales_order_id as string || payload.id as string,
      (payload.shortfall_items || []) as Array<{ productId: string; productName: string; needed: number; available: number }>,
    );
  },
});

registerAutomation({
  key: "ecommerce_to_sales",
  trigger_event: "ecommerce_order_placed",
  module_source: "ecommerce",
  module_target: "sales",
  description: "Create sales order and CRM contact from ecommerce order",
  handler: async (tenantId, userId, payload) => {
    const { onEcommerceOrderPlaced } = await import("@/lib/automations/ecommerce-sales");
    await onEcommerceOrderPlaced(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "subscription_churn_risk",
  trigger_event: "subscription_churn_detected",
  module_source: "subscriptions",
  module_target: "crm",
  description: "Create CRM deal when subscription churn risk is detected",
  handler: async (tenantId, userId, payload) => {
    const { onSubscriptionChurnRisk } = await import("@/lib/automations/subscriptions-crm");
    await onSubscriptionChurnRisk(tenantId, userId, payload as any);
  },
});

// ═══════════════════════════════════════════════════════════════
// SUPPLY CHAIN & MANUFACTURING CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "po_received_to_inventory",
  trigger_event: "purchase_order_received",
  module_source: "purchase",
  module_target: "inventory",
  description: "Update inventory when purchase order goods are received",
  handler: async (tenantId, userId, payload) => {
    const { onPurchaseOrderReceived } = await import("@/lib/automations/purchase-inventory");
    onPurchaseOrderReceived(tenantId, userId, {
      invoice_id: payload.invoice_id as string,
      invoice_number: payload.invoice_number as string,
      items_received: Number(payload.items_received || 0),
    }, payload.order_id as string || payload.id as string);
  },
});

registerAutomation({
  key: "manufacturing_to_inventory",
  trigger_event: "manufacturing_order_completed",
  module_source: "manufacturing",
  module_target: "inventory",
  description: "Update stock when manufacturing order is completed",
  handler: async (tenantId, userId, payload) => {
    const { onManufacturingOrderCompleted } = await import("@/lib/automations/manufacturing-inventory");
    onManufacturingOrderCompleted(tenantId, userId, {
      produced_qty: Number(payload.produced_qty || 0),
      components_consumed: Number(payload.components_consumed || 0),
    }, payload.id as string, payload.order_number as string || "");
  },
});

registerAutomation({
  key: "manufacturing_material_shortage",
  trigger_event: "manufacturing_material_shortage",
  module_source: "manufacturing",
  module_target: "purchase",
  description: "Auto-create purchase order for material shortages",
  handler: async (tenantId, userId, payload) => {
    const { onManufacturingMaterialShortage } = await import("@/lib/automations/manufacturing-purchase");
    await onManufacturingMaterialShortage(
      tenantId, userId,
      payload.manufacturing_order_id as string || payload.id as string,
      payload.bom_id as string || "",
      Number(payload.order_quantity || 0),
    );
  },
});

registerAutomation({
  key: "plm_eco_approved",
  trigger_event: "engineering_change_approved",
  module_source: "plm",
  module_target: "manufacturing",
  description: "Update BOM and notify manufacturing when ECO is approved",
  handler: async (tenantId, userId, payload) => {
    const { onEngineeringChangeApproved } = await import("@/lib/automations/plm-manufacturing");
    await onEngineeringChangeApproved(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "quality_check_failed",
  trigger_event: "quality_check_failed",
  module_source: "quality",
  module_target: "manufacturing",
  description: "Create project task when quality check fails",
  handler: async (tenantId, userId, payload) => {
    const { onQualityCheckFailed } = await import("@/lib/automations/quality-manufacturing");
    await onQualityCheckFailed(tenantId, userId, payload as any);
  },
});

// ═══════════════════════════════════════════════════════════════
// POS & RENTAL CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "pos_sale_to_inventory",
  trigger_event: "pos_sale_recorded",
  module_source: "pos",
  module_target: "inventory",
  description: "Deduct stock when POS sale is recorded",
  handler: async (tenantId, userId, payload) => {
    const { onPosSaleRecorded } = await import("@/lib/automations/pos-inventory");
    await onPosSaleRecorded(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "pos_session_to_finance",
  trigger_event: "pos_session_closed",
  module_source: "pos",
  module_target: "finance",
  description: "Create revenue invoice when POS session is closed",
  handler: async (tenantId, userId, payload) => {
    const { onPosSessionClosed } = await import("@/lib/automations/pos-finance");
    await onPosSessionClosed(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "rental_dispatched_stock",
  trigger_event: "rental_dispatched",
  module_source: "rental",
  module_target: "inventory",
  description: "Update inventory when rental item is dispatched",
  handler: async (tenantId, userId, payload) => {
    const { onRentalDispatched } = await import("@/lib/automations/rental-inventory");
    await onRentalDispatched(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "rental_returned_to_finance",
  trigger_event: "rental_returned",
  module_source: "rental",
  module_target: "finance",
  description: "Create invoice when rental is returned",
  handler: async (tenantId, userId, payload) => {
    const { onRentalReturned } = await import("@/lib/automations/rental-finance");
    await onRentalReturned(tenantId, userId, payload as any);
  },
});

// ═══════════════════════════════════════════════════════════════
// SERVICES CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "field_task_to_invoice",
  trigger_event: "field_task_completed",
  module_source: "field_service",
  module_target: "finance",
  description: "Create invoice when field service task is completed",
  handler: async (tenantId, userId, payload) => {
    const { onFieldTaskCompleted } = await import("@/lib/automations/fieldservice-finance");
    await onFieldTaskCompleted(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "helpdesk_to_project",
  trigger_event: "ticket_escalated",
  module_source: "helpdesk",
  module_target: "projects",
  description: "Create project task when helpdesk ticket is escalated",
  handler: async (tenantId, userId, payload) => {
    const { onTicketEscalated } = await import("@/lib/automations/helpdesk-projects");
    await onTicketEscalated(tenantId, userId, {
      id: payload.id as string,
      subject: payload.subject as string || "",
      description: payload.description as string | null,
      priority: payload.priority as string || "high",
      partner_id: payload.partner_id as string | null,
    });
  },
});

registerAutomation({
  key: "project_completed_to_invoice",
  trigger_event: "project_completed",
  module_source: "projects",
  module_target: "finance",
  description: "Create final invoice when project is completed",
  handler: async (tenantId, userId, payload) => {
    const { onProjectCompleted } = await import("@/lib/automations/projects-finance");
    await onProjectCompleted(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "repair_to_invoice",
  trigger_event: "repair_completed",
  module_source: "repairs",
  module_target: "finance",
  description: "Create invoice when repair is completed",
  handler: async (tenantId, userId, payload) => {
    const { onRepairCompleted } = await import("@/lib/automations/repairs-finance");
    await onRepairCompleted(tenantId, userId, {
      id: payload.id as string,
      order_number: payload.order_number as string || "",
      quotation_amount: Number(payload.quotation_amount || 0),
      partner_id: payload.partner_id as string | null,
    });
  },
});

// ═══════════════════════════════════════════════════════════════
// MAINTENANCE CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "maintenance_to_inventory",
  trigger_event: "maintenance_completed",
  module_source: "maintenance",
  module_target: "inventory",
  description: "Update parts inventory when maintenance is completed",
  handler: async (tenantId, userId, payload) => {
    const { onMaintenanceCompleted } = await import("@/lib/automations/maintenance-inventory");
    onMaintenanceCompleted(tenantId, userId, {
      id: payload.id as string,
      title: payload.title as string || "",
      equipment_id: payload.equipment_id as string | null,
    });
  },
});

registerAutomation({
  key: "maintenance_needs_parts",
  trigger_event: "maintenance_needs_parts",
  module_source: "maintenance",
  module_target: "purchase",
  description: "Auto-order parts when maintenance request requires them",
  handler: async (tenantId, userId, payload) => {
    const { onMaintenanceNeedsParts } = await import("@/lib/automations/maintenance-purchase");
    await onMaintenanceNeedsParts(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "fleet_to_maintenance",
  trigger_event: "fleet_maintenance_due",
  module_source: "fleet",
  module_target: "maintenance",
  description: "Create maintenance request from fleet schedule",
  handler: async (tenantId, userId, payload) => {
    const { onFleetMaintenanceCost } = await import("@/lib/automations/fleet-maintenance");
    await onFleetMaintenanceCost(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "iot_sensor_to_maintenance",
  trigger_event: "sensor_threshold_breach",
  module_source: "iot",
  module_target: "maintenance",
  description: "Create maintenance request from IoT sensor breach",
  handler: async (tenantId, userId, payload) => {
    const { onSensorThresholdBreach } = await import("@/lib/automations/iot-maintenance");
    await onSensorThresholdBreach(tenantId, userId, payload as any);
  },
});

// ═══════════════════════════════════════════════════════════════
// MARKETING CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "booking_to_crm",
  trigger_event: "booking_created",
  module_source: "appointments",
  module_target: "crm",
  description: "Create CRM activity from booking",
  handler: async (tenantId, userId, payload) => {
    const { onBookingCreated } = await import("@/lib/automations/bookings-crm");
    await onBookingCreated(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "event_registration_to_crm",
  trigger_event: "event_registration",
  module_source: "events",
  module_target: "crm",
  description: "Create CRM deal from event registration",
  handler: async (tenantId, userId, payload) => {
    const { onEventRegistration } = await import("@/lib/automations/events-crm");
    await onEventRegistration(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "livechat_to_crm",
  trigger_event: "chat_session_ended",
  module_source: "live_chat",
  module_target: "crm",
  description: "Create CRM contact from live chat session",
  handler: async (tenantId, userId, payload) => {
    const { onChatSessionEnded } = await import("@/lib/automations/livechat-crm");
    await onChatSessionEnded(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "survey_to_crm",
  trigger_event: "survey_response_received",
  module_source: "surveys",
  module_target: "crm",
  description: "Trigger workflows from survey responses",
  handler: async (tenantId, userId, payload) => {
    const { onSurveyCompleted } = await import("@/lib/automations/surveys-crm");
    onSurveyCompleted(tenantId, userId, {
      id: payload.id as string,
      title: payload.title as string || "",
      response_count: Number(payload.response_count || 0),
    });
  },
});

registerAutomation({
  key: "email_campaign_to_crm",
  trigger_event: "campaign_engagement",
  module_source: "email_marketing",
  module_target: "crm",
  description: "Create CRM activity from email campaign engagement",
  handler: async (tenantId, userId, payload) => {
    const { onCampaignEngagement } = await import("@/lib/automations/emailmarketing-crm");
    await onCampaignEngagement(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "sms_reply_to_crm",
  trigger_event: "sms_reply_received",
  module_source: "sms_marketing",
  module_target: "crm",
  description: "Create CRM activity from SMS reply",
  handler: async (tenantId, userId, payload) => {
    const { onSmsReplyReceived } = await import("@/lib/automations/smsmarketing-crm");
    await onSmsReplyReceived(tenantId, userId, payload as any);
  },
});

registerAutomation({
  key: "social_lead_to_crm",
  trigger_event: "social_lead_captured",
  module_source: "social_marketing",
  module_target: "crm",
  description: "Create CRM deal and contact from social media lead",
  handler: async (tenantId, userId, payload) => {
    const { onSocialLeadCaptured } = await import("@/lib/automations/socialmarketing-crm");
    await onSocialLeadCaptured(tenantId, userId, payload as any);
  },
});

// ═══════════════════════════════════════════════════════════════
// APPROVAL CHAIN
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "approval_dispatch",
  trigger_event: "approval_decision",
  module_source: "approvals",
  module_target: "source_module",
  description: "Dispatch approval decision back to the requesting module",
  handler: async (tenantId, userId, payload) => {
    const { onApprovalDecision } = await import("@/lib/automations/approvals-dispatch");
    await onApprovalDecision(tenantId, userId, payload as any);
  },
});

// ═══════════════════════════════════════════════════════════════
// COMMUNICATION CHAINS
// ═══════════════════════════════════════════════════════════════

registerAutomation({
  key: "comm_shift_completed_notify",
  trigger_event: "shift_completed",
  module_source: "client_management",
  module_target: "communications",
  description: "Send shift completion summary email to client/family when a shift is completed",
  handler: async (tenantId, userId, payload) => {
    const { sendCommunication } = await import("@/lib/communication-service");
    const clientEmail = payload.client_email as string;
    if (!clientEmail) return;
    await sendCommunication({
      toAddress: clientEmail,
      subject: `Shift completed for ${payload.client_name || "client"}`,
      bodyPreview: `A shift was completed on ${new Date().toLocaleDateString()}.`,
      entityType: "shift",
      entityId: payload.shift_id as string,
      triggeredBy: "automation",
      triggeredById: "comm_shift_completed_notify",
    });
  },
});

registerAutomation({
  key: "comm_invoice_created_notify",
  trigger_event: "invoice_created",
  module_source: "finance",
  module_target: "communications",
  description: "Send invoice notification email when a new invoice is created",
  handler: async (tenantId, userId, payload) => {
    const { sendCommunication } = await import("@/lib/communication-service");
    const recipientEmail = payload.partner_email as string;
    if (!recipientEmail) return;
    await sendCommunication({
      toAddress: recipientEmail,
      subject: `Invoice ${payload.invoice_number || ""} - Payment Due`,
      bodyPreview: `A new invoice has been generated for $${payload.total || 0}.`,
      templateName: "invoice-notification",
      templateData: { invoiceNumber: payload.invoice_number, total: payload.total },
      entityType: "invoice",
      entityId: payload.entity_id as string,
      triggeredBy: "automation",
      triggeredById: "comm_invoice_created_notify",
    });
  },
});

registerAutomation({
  key: "comm_client_welcome",
  trigger_event: "client_created",
  module_source: "client_management",
  module_target: "communications",
  description: "Send welcome email when a new client is onboarded",
  handler: async (tenantId, userId, payload) => {
    const { sendCommunication } = await import("@/lib/communication-service");
    const email = payload.email as string;
    if (!email) return;
    await sendCommunication({
      toAddress: email,
      subject: `Welcome, ${payload.name || ""}!`,
      bodyPreview: `Thank you for joining us. Your account has been set up and a team member will be in touch shortly.`,
      entityType: "client",
      entityId: payload.entity_id as string || payload.id as string,
      triggeredBy: "automation",
      triggeredById: "comm_client_welcome",
    });
  },
});

registerAutomation({
  key: "comm_incident_escalation",
  trigger_event: "incident_escalated",
  module_source: "client_management",
  module_target: "communications",
  description: "Notify managers via email when an incident is escalated",
  handler: async (tenantId, userId, payload) => {
    const { sendCommunication } = await import("@/lib/communication-service");
    const managerEmail = payload.manager_email as string;
    if (!managerEmail) return;
    await sendCommunication({
      toAddress: managerEmail,
      subject: `[URGENT] Incident escalated: ${payload.title || ""}`,
      bodyPreview: `An incident has been escalated and requires immediate attention.`,
      entityType: "incident",
      entityId: payload.entity_id as string,
      triggeredBy: "automation",
      triggeredById: "comm_incident_escalation",
    });
  },
});

console.log("[AutomationRegistry] All automations registered (incl. communications)");
