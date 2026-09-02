/* ============================================================================
   ProtectorCare / Provider OS — SINGLE SOURCE OF TRUTH for rates & rules.
   Every prototype in the design set carries an inlined copy of these values;
   this file is the canonical artifact the repo should import, and
   engine.test.js proves the prototypes' inlined copies match it.

   Verification status (see VERIFICATION-STATUS.md, 15 Aug 2026):
   - NDIS prices: VERIFIED against NDIS Pricing Schedule 2026-27 v1.2 (22 Jul 2026).
   - SCHADS: VERIFIED against FWO award library MA000100 (operative 1 Jul 2026)
     + concordant pay-guide secondaries; pay-guide PDF dollar cells pending a
     2-minute human download.
   - Funding periods / RP deadline: VERIFIED against NDIA guideline 8 Jul 2026
     and NDIS Commission guidance.
   - SECURING ACT UPDATE (verified aph.gov.au 2 Sep 2026): the Securing Bill is
     now the NDIS Amendment (Securing the NDIS for Future Generations) Act 2026,
     No. 66 of 2026 — Senate passed 18 Aug (+32 govt amendments), both Houses
     19 Aug, ASSENT 20 Aug 2026. 7-days-post-assent provisions commenced
     27 Aug 2026 (incl. 7-yr record retention, enforcement, pricing governance).
     90-day claim window commences 1 Dec 2026. Rollover ends 1 Feb 2027.
     TODO: review the 32 Senate amendments (legislation.gov.au C2026A00066)
     before relying on clause-level detail.
   ========================================================================== */

const RATES = {
  meta: {
    effectiveFrom: '2026-07-01',
    ndisSource: 'NDIS Pricing Schedule 2026-27 v1.2 (national, non-remote)',
    awardSource: 'SCHADS MA000100, SACS disability stream (ERO-inclusive pay-guide rates)',
    priceControlMode: 'recommended_max', // 2026-27: warn, don't reject. Flippable if ministerial determinations arrive (PENDING_BILL).
  },

  ndis: {
    hourly: { wd: 73.58, eve: 81.07, sat: 103.54, sun: 133.50, ph: 163.46, night: 82.57 },
    sleepoverEach: 311.79,
    items: {
      wd:  '01_011_0107_1_1', eve: '01_015_0107_1_1', sat: '01_013_0107_1_1',
      sun: '01_014_0107_1_1', ph:  '01_012_0107_1_1', night: '01_002_0107_1_1',
      sleepover: '01_010_0107_1_1',
      providerTravelNonLabour: '01_799_0138_1_1', // catalogue v1.1: "Provider travel - non-labour costs", unit E @ $1 — claim quantity = dollars
    },
    /* SIL claims use the DEDICATED 0138 series (verified from catalogue XLSX v1.1,
       2 Sep 2026) — the IRSS flag lives on THESE items, not the core 0107 series.
       Prices match the core hourly rates; item numbers differ. */
    silItems: {
      standard: { wd:'01_801_0138_1_1', eve:'01_802_0138_1_1', night:'01_803_0138_1_1',
                  sat:'01_804_0138_1_1', sun:'01_805_0138_1_1', ph:'01_806_0138_1_1' },
      highIntensity: { wd:'01_811_0138_1_1', eve:'01_812_0138_1_1', night:'01_813_0138_1_1',
                       sat:'01_814_0138_1_1', sun:'01_815_0138_1_1', ph:'01_816_0138_1_1' },
      highIntensityHourly: { wd:79.60, eve:87.70, night:89.32, sat:112.01, sun:144.42, ph:176.84 },
      sleepover: '01_832_0138_1_1', // $311.79 Each — SIL sleepover item, not 01_010
      weekly: '01_821_0138_1_1', exitPermanent: '01_822_0138_1_1',
    },
    /* Therapy items — CANONICAL (verified from catalogue XLSX v1.1, 2 Sep 2026).
       Suffix variants _CA/_NF/_PT/_RR/_TH exist as their own items; _PT prices at 50%. */
    therapyItems: {
      physio: { item:'15_055_0128_1_3', hourly:183.99, travelHourly:92.00 },
      psych:  { item:'15_054_0128_1_3', hourly:252.99, travelHourly:126.50 },
    },
    travel: {
      mmmCapMinutes: { '1-3': 30, '4-5': 60, '6-7': null }, // null = no cap, +40/50% loading
      nonLabourPerKm: 0.99, modifiedVehiclePerKm: 2.76,
      therapyTravelPct: 0.50, // therapists claim travel at 50% since 1 Jul 2025; DSWs at 100%
    },
    cancellation: {
      dswClearDays: 7, otherClearBusinessDays: 2,
      conditions: ['could_not_refill', 'worker_had_to_be_paid', 'term_in_service_agreement'],
    },
    claimTypes: ['', 'CANC', 'TRAN', 'NF2F', 'THLT', 'REPW', 'IRSS'],
    cancellationReasons: ['NSDH', 'NSDF', 'NSDT', 'NSDO'],
    bpr: {
      columns: ['RegistrationNumber','NDISNumber','SupportsDeliveredFrom','SupportsDeliveredTo',
        'SupportNumber','ClaimReference','Quantity','Hours','UnitPrice','GSTCode','AuthorisedBy',
        'ParticipantApproved','InKindFundingProgram','ClaimType','CancellationReason','ABN of Support Provider'],
      hoursFormat: 'HHH:MM', filenameMaxChars: 20, gstDefault: 'P2', maxRows: 5000,
      alliedHealthSuffixes: ['_CA','_NF','_PT','_RR','_TH'], // 2026-27: suffix in item number, ClaimType blank
    },
    fundingPeriods: {
      defaultMonths: 3,
      monthly: ['SIL', 'plan_management_fees', 'SDA', 'aged_care_cross_billing', 'core_daily_living_over_200k'],
      firstPeriodRelease: ['assistive_technology', 'home_mods', 'vehicle_mods', 'AT_repairs'],
      rolloverWithinPlanOnly: true,
    },
    claimWindowDays: { before20261201: 730, from20261201: 90 }, // ENACTED: Act No. 66 of 2026 — 90 days for supports delivered from 1 Dec 2026
    rolloverEndsFrom: '2027-02-01', // ENACTED: no rollover of unspent funds at plan renewal
  },

  schads: {
    base: { 'L2.1': 36.22, 'L3.1': 40.49 }, // $/h, ERO-inclusive disability rates
    casualLoading: 0.25,
    mult: {
      perm:   { wd: 1.00, eve: 1.125, night: 1.15, sat: 1.50, sun: 2.00, ph: 2.50 },
      casual: { wd: 1.25, eve: 1.375, night: 1.40, sat: 1.75, sun: 2.25, ph: 2.75 },
    },
    /* VERIFIED against FWO pay guide MA000100 dated 1 Sep 2026 (downloaded 2 Sep):
       L2.1 $36.22 / L3.1 $40.49; FT-PT Sat/Sun/PH cells exactly base × mult;
       casual cells are published CENT-ROUNDED per cell (L2.1: $45.28, Sat $63.39,
       Sun $81.50, PH $99.61; L3.1: $50.61/$70.86/$91.10/$111.35). Raw base×mult
       gives 45.275 etc. — payroll should pay the PUBLISHED cell; flag the ½-cent
       rounding policy in the payroll-compliance signoff. */
    casualCellsPublished: { 'L2.1':{wd:45.28,sat:63.39,sun:81.50,ph:99.61},
                            'L3.1':{wd:50.61,sat:70.86,sun:91.10,ph:111.35} },
    sleepoverAllowance: 62.87,          // VERIFIED pay guide 1 Sep 2026: "$62.87 for each sleepover"
    brokenShift: { one: 21.81, two: 28.87 },
    overtime: { permFirst2h: 1.5, casualInclLoading: 1.75 }, // simplified; verify clause detail
    weeklyOrdinaryHours: 38,
    oncosts: { super: 0.12, workersComp: 0.03 }, // workersComp configurable per state/insurer; super OTE base for allowances needs payroll signoff
  },

  clocks: {
    reportableCat1to5Hours: 24, reportableCat6BusinessDays: 5, finalReportBusinessDays: 60,
    rpMonthlyReportBusinessDays: 5, // Commission guidance: within 5 BD of month end
    bspInterimMonths: 1, bspComprehensiveMonths: 6,
    screeningValidYears: 5, screeningRenewalWindowDays: 90,
    retentionYears: 7, ndbAssessmentDays: 30, admDisclosureFrom: '2026-12-10',
  },
};

/* ---------------- engine functions (mirror the verified prototypes) -------- */

function workerHourly(level, employment, window_) {
  const m = RATES.schads.mult[employment][window_];
  return RATES.schads.base[level] * m;
}
function loaded(wage) {
  const o = RATES.schads.oncosts;
  return wage * (1 + o.super + o.workersComp);
}
function shiftCost({ level, employment, hoursByWindow = {}, sleepovers = 0, sleepActiveHours = 0, sleepActiveWindow = 'sun' }) {
  let wage = 0;
  for (const [w, h] of Object.entries(hoursByWindow)) wage += workerHourly(level, employment, w) * h;
  wage += sleepovers * RATES.schads.sleepoverAllowance;
  wage += sleepActiveHours * workerHourly(level, employment, sleepActiveWindow);
  return { wage, total: loaded(wage) };
}
function shiftRevenue({ hoursByWindow = {}, sleepovers = 0, sleepActiveHours = 0, sleepActiveWindow = 'sun', shareRatio = 1 }) {
  let rev = 0;
  for (const [w, h] of Object.entries(hoursByWindow)) rev += RATES.ndis.hourly[w] * h;
  rev += sleepovers * RATES.ndis.sleepoverEach;
  rev += sleepActiveHours * RATES.ndis.hourly[sleepActiveWindow];
  return rev * shareRatio; // shareRatio: 1 for 1:1 house totals; per-resident share = 1/ratio
}
function marginPct(revenue, cost) { return revenue ? (100 * (revenue - cost) / revenue) : 0; }
function decimalToHHMM(dec) {
  const m = Math.round(dec * 60);
  return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
}
/* largest-remainder minute split so shared house totals stay exact */
function splitMinutes(totalMinutes, ways) {
  const base = Math.floor(totalMinutes / ways), rem = totalMinutes - base * ways;
  return Array.from({ length: ways }, (_, i) => base + (i < rem ? 1 : 0));
}

const API = { RATES, workerHourly, loaded, shiftCost, shiftRevenue, marginPct, decimalToHHMM, splitMinutes };
if (typeof module !== 'undefined') module.exports = API;
if (typeof window !== 'undefined') window.ProviderRates = API;
