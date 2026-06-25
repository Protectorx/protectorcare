import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * SCHADS Award Pay Calculation Engine
 * Social, Community, Home Care and Disability Services Industry Award
 * 
 * Calculates pay based on:
 * - Classification level (1-8) with pay points
 * - Day type (weekday, saturday, sunday, public_holiday)
 * - Time-of-day loadings (evening 6pm-midnight, night midnight-6am)
 * - Overtime (first 2h at 150%, then 200%)
 * - Allowances (sleepover, broken shift)
 */

export type DayType = "weekday" | "saturday" | "sunday" | "public_holiday";
export type ShiftTimeband = "normal" | "evening" | "night";

export interface SchadsRate {
  id: string;
  classification_level: number;
  pay_point: number;
  description: string;
  base_hourly_rate: number;
  saturday_multiplier: number;
  sunday_multiplier: number;
  public_holiday_multiplier: number;
  evening_loading: number;
  night_loading: number;
  overtime_first_2h_multiplier: number;
  overtime_after_2h_multiplier: number;
  sleepover_allowance: number;
  broken_shift_allowance: number;
}

export interface SchadsPayResult {
  baseRate: number;
  effectiveRate: number;
  penaltyMultiplier: number;
  penaltyType: DayType;
  normalHours: number;
  overtimeHours: number;
  loadingAmount: number;
  overtimeAmount: number;
  allowanceAmount: number;
  basePay: number;
  totalPay: number;
  schadsLevel: number;
  breakdown: string;
}

/**
 * Determine day type from a date string
 */
export function getDayType(dateStr: string, publicHolidays: string[] = []): DayType {
  if (publicHolidays.includes(dateStr)) return "public_holiday";
  const day = new Date(dateStr).getDay();
  if (day === 6) return "saturday";
  if (day === 0) return "sunday";
  return "weekday";
}

/**
 * Determine time-of-day loading band from shift start/end times
 */
export function getTimeband(startTime: string, endTime: string): ShiftTimeband {
  const startHour = parseInt(startTime.split(":")[0], 10);
  const endHour = parseInt(endTime.split(":")[0], 10);
  
  // Night: any hours between 00:00 and 06:00
  if (startHour < 6 || endHour <= 6) return "night";
  // Evening: any hours between 18:00 and 00:00
  if (startHour >= 18 || endHour > 20) return "evening";
  return "normal";
}

/**
 * Fetch the SCHADS rate for a given classification level
 */
export async function getSchadsRate(
  tenantId: string,
  level: number,
  payPoint: number = 1
): Promise<SchadsRate | null> {
  const { data } = await dbUntyped.from("schads_pay_rates")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("classification_level", level)
    .eq("pay_point", payPoint)
    .eq("is_active", true)
    .lte("effective_from", new Date().toISOString().split("T")[0])
    .order("effective_from", { ascending: false })
    .limit(1)
    .maybeSingle();

  return data;
}

/**
 * Calculate SCHADS pay for a shift
 */
export function calculateSchadsPay(
  rate: SchadsRate,
  workedHours: number,
  dayType: DayType,
  startTime: string = "09:00",
  endTime: string = "17:00",
  standardDayHours: number = 7.6,
  isSleepover: boolean = false,
  isBrokenShift: boolean = false
): SchadsPayResult {
  const baseRate = rate.base_hourly_rate;
  
  // Penalty multiplier based on day type
  let penaltyMultiplier = 1.0;
  switch (dayType) {
    case "saturday": penaltyMultiplier = rate.saturday_multiplier; break;
    case "sunday": penaltyMultiplier = rate.sunday_multiplier; break;
    case "public_holiday": penaltyMultiplier = rate.public_holiday_multiplier; break;
  }

  // Time-of-day loading
  const timeband = getTimeband(startTime, endTime);
  let loadingPct = 0;
  if (timeband === "evening") loadingPct = rate.evening_loading;
  if (timeband === "night") loadingPct = rate.night_loading;

  // Calculate normal vs overtime hours
  const normalHours = Math.min(workedHours, standardDayHours);
  const overtimeHours = Math.max(0, workedHours - standardDayHours);

  // Base pay with penalty
  const effectiveRate = baseRate * penaltyMultiplier;
  const basePay = normalHours * effectiveRate;

  // Loading on normal hours
  const loadingAmount = normalHours * baseRate * loadingPct;

  // Overtime calculation
  let overtimeAmount = 0;
  if (overtimeHours > 0) {
    const ot1 = Math.min(overtimeHours, 2);
    const ot2 = Math.max(0, overtimeHours - 2);
    overtimeAmount = (ot1 * baseRate * rate.overtime_first_2h_multiplier) +
                     (ot2 * baseRate * rate.overtime_after_2h_multiplier);
  }

  // Allowances
  let allowanceAmount = 0;
  if (isSleepover) allowanceAmount += rate.sleepover_allowance;
  if (isBrokenShift) allowanceAmount += rate.broken_shift_allowance;

  const totalPay = basePay + loadingAmount + overtimeAmount + allowanceAmount;

  // Build breakdown string
  const parts: string[] = [];
  parts.push(`L${rate.classification_level}.${rate.pay_point}: ${normalHours.toFixed(1)}h × $${effectiveRate.toFixed(2)}`);
  if (dayType !== "weekday") parts.push(`${dayType} penalty ×${penaltyMultiplier}`);
  if (loadingAmount > 0) parts.push(`${timeband} loading +$${loadingAmount.toFixed(2)}`);
  if (overtimeHours > 0) parts.push(`OT ${overtimeHours.toFixed(1)}h +$${overtimeAmount.toFixed(2)}`);
  if (allowanceAmount > 0) parts.push(`Allowances +$${allowanceAmount.toFixed(2)}`);

  return {
    baseRate,
    effectiveRate,
    penaltyMultiplier,
    penaltyType: dayType,
    normalHours,
    overtimeHours,
    loadingAmount,
    overtimeAmount,
    allowanceAmount,
    basePay,
    totalPay: Math.round(totalPay * 100) / 100,
    schadsLevel: rate.classification_level,
    breakdown: parts.join(" · "),
  };
}

/**
 * Full SCHADS pay calculation from shift data (fetches rate from DB)
 */
export async function calculateShiftSchadsPay(
  tenantId: string,
  schadsLevel: number,
  payPoint: number,
  workedHours: number,
  shiftDate: string,
  startTime: string,
  endTime: string,
  publicHolidays: string[] = [],
  isSleepover: boolean = false,
  isBrokenShift: boolean = false
): Promise<SchadsPayResult | null> {
  const rate = await getSchadsRate(tenantId, schadsLevel, payPoint);
  if (!rate) return null;

  const dayType = getDayType(shiftDate, publicHolidays);
  return calculateSchadsPay(rate, workedHours, dayType, startTime, endTime, 7.6, isSleepover, isBrokenShift);
}

/**
 * Default SCHADS rates (FY2025-26) for seeding
 */
export const DEFAULT_SCHADS_RATES = [
  { level: 1, point: 1, desc: "Level 1 - Entry Level (Home Care Employee)", rate: 29.28 },
  { level: 2, point: 1, desc: "Level 2.1 - Home Care Worker", rate: 30.58 },
  { level: 2, point: 2, desc: "Level 2.2 - Home Care Worker", rate: 31.08 },
  { level: 2, point: 3, desc: "Level 2.3 - Home Care Worker", rate: 31.37 },
  { level: 3, point: 1, desc: "Level 3.1 - Senior Home Care Worker / Community Services", rate: 32.41 },
  { level: 3, point: 2, desc: "Level 3.2 - Senior Home Care Worker / Community Services", rate: 32.90 },
  { level: 4, point: 1, desc: "Level 4.1 - Coordinator / Team Leader", rate: 34.63 },
  { level: 4, point: 2, desc: "Level 4.2 - Coordinator / Team Leader", rate: 35.48 },
  { level: 5, point: 1, desc: "Level 5.1 - Specialist / Senior Coordinator", rate: 37.58 },
  { level: 5, point: 2, desc: "Level 5.2 - Specialist / Senior Coordinator", rate: 38.21 },
  { level: 6, point: 1, desc: "Level 6.1 - Manager / Program Lead", rate: 41.31 },
  { level: 7, point: 1, desc: "Level 7.1 - Senior Manager / Director", rate: 43.50 },
  { level: 8, point: 1, desc: "Level 8.1 - Executive / Organisational Lead", rate: 47.23 },
];
