/* ============================================================================
   ProtectorCare — SINGLE SOURCE OF TRUTH for NDIS prices, SCHADS award cells,
   statutory clocks, and claim-format rules.

   TypeScript port of handoff/engine/rates.js (2 Sep 2026), values unchanged.
   handoff/engine/engine.test.js's 18 assertions are ported to
   src/test/rates-engine.test.ts and must stay green. Import this module —
   never re-type one of these numbers at a call site.

   Verification provenance (see handoff/docs/VERIFICATION-STATUS.md):
   - NDIS prices: VERIFIED against NDIS Pricing Schedule 2026-27 v1.2 and the
     support catalogue XLSX v1.1 (parsed 2 Sep 2026, 976 items).
   - SCHADS: VERIFIED against FWO pay guide MA000100 dated 1 Sep 2026
     (SACS disability stream, ERO-inclusive).
   - Securing Act: NDIS Amendment (Securing the NDIS for Future Generations)
     Act 2026, No. 66 of 2026 — assent 20 Aug 2026. 7-yr retention live since
     27 Aug 2026; 90-day claim window for supports delivered from 1 Dec 2026;
     no rollover of unspent funds at plan renewal from 1 Feb 2027.
     TODO: review the 32 Senate amendments (C2026A00066) before relying on
     clause-level Act detail.
   ========================================================================== */

export type RateWindow = 'wd' | 'eve' | 'night' | 'sat' | 'sun' | 'ph';
export type Employment = 'perm' | 'casual';
export type AwardLevel = 'L2.1' | 'L3.1';

export const RATES = {
  meta: {
    effectiveFrom: '2026-07-01',
    ndisSource: 'NDIS Pricing Schedule 2026-27 v1.2 (national, non-remote)',
    awardSource: 'SCHADS MA000100, SACS disability stream (ERO-inclusive pay-guide rates)',
    // 2026-27: prices are a "recommended max" — warn, don't reject. Keep
    // flippable in case ministerial determinations arrive.
    priceControlMode: 'recommended_max' as 'recommended_max' | 'hard_cap',
  },

  ndis: {
    hourly: { wd: 73.58, eve: 81.07, sat: 103.54, sun: 133.50, ph: 163.46, night: 82.57 } as Record<RateWindow, number>,
    sleepoverEach: 311.79,
    items: {
      wd: '01_011_0107_1_1', eve: '01_015_0107_1_1', sat: '01_013_0107_1_1',
      sun: '01_014_0107_1_1', ph: '01_012_0107_1_1', night: '01_002_0107_1_1',
      sleepover: '01_010_0107_1_1',
      // catalogue v1.1: "Provider travel - non-labour costs", unit E @ $1 —
      // claim quantity = dollars.
      providerTravelNonLabour: '01_799_0138_1_1',
    },
    /* SIL claims use the DEDICATED 0138 series (verified from catalogue XLSX
       v1.1, 2 Sep 2026) — the IRSS flag lives on THESE items, not the core
       0107 series. Prices match the core hourly rates; item numbers differ. */
    silItems: {
      standard: {
        wd: '01_801_0138_1_1', eve: '01_802_0138_1_1', night: '01_803_0138_1_1',
        sat: '01_804_0138_1_1', sun: '01_805_0138_1_1', ph: '01_806_0138_1_1',
      } as Record<RateWindow, string>,
      highIntensity: {
        wd: '01_811_0138_1_1', eve: '01_812_0138_1_1', night: '01_813_0138_1_1',
        sat: '01_814_0138_1_1', sun: '01_815_0138_1_1', ph: '01_816_0138_1_1',
      } as Record<RateWindow, string>,
      highIntensityHourly: { wd: 79.60, eve: 87.70, night: 89.32, sat: 112.01, sun: 144.42, ph: 176.84 } as Record<RateWindow, number>,
      sleepover: '01_832_0138_1_1', // $311.79 Each — SIL sleepover item, not 01_010
      weekly: '01_821_0138_1_1',
      exitPermanent: '01_822_0138_1_1',
    },
    /* Therapy items — canonical per catalogue XLSX v1.1. Suffix variants
       _CA/_NF/_PT/_RR/_TH exist as their own catalogue rows with blank
       ClaimType in the BPR; _PT prices at 50%. */
    therapyItems: {
      physio: { item: '15_055_0128_1_3', hourly: 183.99, travelHourly: 92.00 },
      psych: { item: '15_054_0128_1_3', hourly: 252.99, travelHourly: 126.50 },
    },
    travel: {
      mmmCapMinutes: { '1-3': 30, '4-5': 60, '6-7': null } as Record<string, number | null>,
      nonLabourPerKm: 0.99,
      modifiedVehiclePerKm: 2.76,
      therapyTravelPct: 0.50, // therapists claim travel at 50% since 1 Jul 2025; DSWs at 100%
    },
    cancellation: {
      dswClearDays: 7,
      otherClearBusinessDays: 2,
      conditions: ['could_not_refill', 'worker_had_to_be_paid', 'term_in_service_agreement'],
    },
    claimTypes: ['', 'CANC', 'TRAN', 'NF2F', 'THLT', 'REPW', 'IRSS'],
    cancellationReasons: ['NSDH', 'NSDF', 'NSDT', 'NSDO'],
    bpr: {
      columns: [
        'RegistrationNumber', 'NDISNumber', 'SupportsDeliveredFrom', 'SupportsDeliveredTo',
        'SupportNumber', 'ClaimReference', 'Quantity', 'Hours', 'UnitPrice', 'GSTCode',
        'AuthorisedBy', 'ParticipantApproved', 'InKindFundingProgram', 'ClaimType',
        'CancellationReason', 'ABN of Support Provider',
      ],
      hoursFormat: 'HHH:MM',
      filenameMaxChars: 20,
      gstDefault: 'P2',
      maxRows: 5000,
      alliedHealthSuffixes: ['_CA', '_NF', '_PT', '_RR', '_TH'], // 2026-27: suffix in item number, ClaimType blank
    },
    fundingPeriods: {
      defaultMonths: 3,
      monthly: ['SIL', 'plan_management_fees', 'SDA', 'aged_care_cross_billing', 'core_daily_living_over_200k'],
      firstPeriodRelease: ['assistive_technology', 'home_mods', 'vehicle_mods', 'AT_repairs'],
      rolloverWithinPlanOnly: true,
    },
    // ENACTED (Act No. 66 of 2026): 90 days for supports delivered from
    // 1 Dec 2026. The check must be date-conditional on the delivery date.
    claimWindowDays: { before20261201: 730, from20261201: 90 },
    rolloverEndsFrom: '2027-02-01', // ENACTED: no rollover of unspent funds at plan renewal
  },

  schads: {
    base: { 'L2.1': 36.22, 'L3.1': 40.49 } as Record<AwardLevel, number>, // $/h, ERO-inclusive disability rates
    casualLoading: 0.25,
    mult: {
      perm: { wd: 1.00, eve: 1.125, night: 1.15, sat: 1.50, sun: 2.00, ph: 2.50 },
      casual: { wd: 1.25, eve: 1.375, night: 1.40, sat: 1.75, sun: 2.25, ph: 2.75 },
    } as Record<Employment, Record<RateWindow, number>>,
    /* FWO pay guide MA000100 (1 Sep 2026) publishes casual dollar cells
       CENT-ROUNDED per cell — $45.28 where base×mult gives $45.275. Payroll
       should pay the PUBLISHED cell; the ½-cent rounding policy needs
       payroll-compliance signoff before go-live. */
    casualCellsPublished: {
      'L2.1': { wd: 45.28, sat: 63.39, sun: 81.50, ph: 99.61 },
      'L3.1': { wd: 50.61, sat: 70.86, sun: 91.10, ph: 111.35 },
    } as Record<AwardLevel, Partial<Record<RateWindow, number>>>,
    sleepoverAllowance: 62.87, // pay guide 1 Sep 2026: "$62.87 for each sleepover"
    brokenShift: { one: 21.81, two: 28.87 },
    overtime: { permFirst2h: 1.5, casualInclLoading: 1.75 }, // simplified; verify clause detail before payroll relies on it
    weeklyOrdinaryHours: 38,
    minEngagementHoursDisability: 2, // SCHADS disability minimum engagement — price paid hours, not rostered hours
    // workersComp configurable per state/insurer; super OTE base for the
    // sleepover allowance needs payroll signoff.
    oncosts: { super: 0.12, workersComp: 0.03 },
  },

  clocks: {
    reportableCat1to5Hours: 24,
    reportableCat6BusinessDays: 5,
    finalReportBusinessDays: 60,
    rpMonthlyReportBusinessDays: 5, // Commission guidance: within 5 BD of month end; keep configurable
    bspInterimMonths: 1,
    bspComprehensiveMonths: 6,
    screeningValidYears: 5,
    screeningRenewalWindowDays: 90,
    retentionYears: 7, // live since 27 Aug 2026
    ndbAssessmentDays: 30,
    admDisclosureFrom: '2026-12-10', // APP 1 automated-decision-making disclosure
  },
} as const;

/* ---------------- engine functions (mirror the verified prototypes) -------- */

export interface ShiftCostInput {
  level: AwardLevel;
  employment: Employment;
  hoursByWindow?: Partial<Record<RateWindow, number>>;
  sleepovers?: number;
  sleepActiveHours?: number;
  sleepActiveWindow?: RateWindow;
}

export interface ShiftRevenueInput {
  hoursByWindow?: Partial<Record<RateWindow, number>>;
  sleepovers?: number;
  sleepActiveHours?: number;
  sleepActiveWindow?: RateWindow;
  /** 1 for 1:1 house totals; per-resident share = 1/ratio */
  shareRatio?: number;
}

export function workerHourly(level: AwardLevel, employment: Employment, window: RateWindow): number {
  return RATES.schads.base[level] * RATES.schads.mult[employment][window];
}

export function loaded(wage: number): number {
  const o = RATES.schads.oncosts;
  return wage * (1 + o.super + o.workersComp);
}

export function shiftCost({
  level, employment, hoursByWindow = {}, sleepovers = 0, sleepActiveHours = 0, sleepActiveWindow = 'sun',
}: ShiftCostInput): { wage: number; total: number } {
  let wage = 0;
  for (const [w, h] of Object.entries(hoursByWindow) as [RateWindow, number][]) {
    wage += workerHourly(level, employment, w) * h;
  }
  wage += sleepovers * RATES.schads.sleepoverAllowance;
  wage += sleepActiveHours * workerHourly(level, employment, sleepActiveWindow);
  return { wage, total: loaded(wage) };
}

export function shiftRevenue({
  hoursByWindow = {}, sleepovers = 0, sleepActiveHours = 0, sleepActiveWindow = 'sun', shareRatio = 1,
}: ShiftRevenueInput): number {
  let rev = 0;
  for (const [w, h] of Object.entries(hoursByWindow) as [RateWindow, number][]) {
    rev += RATES.ndis.hourly[w] * h;
  }
  rev += sleepovers * RATES.ndis.sleepoverEach;
  rev += sleepActiveHours * RATES.ndis.hourly[sleepActiveWindow];
  return rev * shareRatio;
}

export function marginPct(revenue: number, cost: number): number {
  return revenue ? (100 * (revenue - cost)) / revenue : 0;
}

export function decimalToHHMM(dec: number): string {
  const m = Math.round(dec * 60);
  return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
}

/** Largest-remainder minute split so shared house totals stay exact. */
export function splitMinutes(totalMinutes: number, ways: number): number[] {
  const base = Math.floor(totalMinutes / ways);
  const rem = totalMinutes - base * ways;
  return Array.from({ length: ways }, (_, i) => base + (i < rem ? 1 : 0));
}

/** Claim window in days for a support, conditional on its delivery date (Act No. 66 of 2026). */
export function claimWindowDaysFor(deliveryDate: string | Date): number {
  const d = typeof deliveryDate === 'string' ? deliveryDate : deliveryDate.toISOString().slice(0, 10);
  return d >= '2026-12-01' ? RATES.ndis.claimWindowDays.from20261201 : RATES.ndis.claimWindowDays.before20261201;
}
