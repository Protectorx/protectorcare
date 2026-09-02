/* Port of handoff/engine/engine.test.js — proves the canonical engine
   reproduces every number the design prototypes verified against primary
   sources (NDIS Pricing Schedule 2026-27 v1.2, FWO MA000100 pay guide
   1 Sep 2026). 18 assertions; must stay green. If one of these fails after
   an edit to rates-engine.ts, the edit changed a verified constant. */
import { describe, expect, it } from 'vitest';
import {
  RATES, claimWindowDaysFor, decimalToHHMM, marginPct, shiftCost, shiftRevenue,
  splitMinutes, workerHourly,
} from '@/lib/rates-engine';

describe('roster prototype margins', () => {
  it('s1: Alex casual L2.1, 4h wd + 0.5h paid travel vs 4.3h claimable → 25.9%', () => {
    const cost = shiftCost({ level: 'L2.1', employment: 'casual', hoursByWindow: { wd: 4.5 } }).total;
    const rev = shiftRevenue({ hoursByWindow: { wd: 4.3 } });
    expect(Math.abs(marginPct(rev, cost) - 25.9)).toBeLessThan(0.15);
  });

  it('s6: Sam casual L3.1, 4h Sunday → 21.5%', () => {
    const cost = shiftCost({ level: 'L3.1', employment: 'casual', hoursByWindow: { sun: 4 } }).total;
    const rev = shiftRevenue({ hoursByWindow: { sun: 4 } });
    expect(Math.abs(marginPct(rev, cost) - 21.5)).toBeLessThan(0.15);
  });

  it('s9: sleepover allowance + 1h sat active vs sleepover item + 1h sat → 65%', () => {
    const cost = shiftCost({ level: 'L2.1', employment: 'casual', sleepovers: 1, sleepActiveHours: 1, sleepActiveWindow: 'sat' }).total;
    const rev = shiftRevenue({ sleepovers: 1, sleepActiveHours: 1, sleepActiveWindow: 'sat' });
    expect(Math.abs(marginPct(rev, cost) - 65.0)).toBeLessThan(0.2);
  });
});

describe('payrun prototype', () => {
  const sam = shiftCost({ level: 'L3.1', employment: 'casual', hoursByWindow: { wd: 4, eve: 3, sun: 4 } }).wage;
  const alexBase = shiftCost({ level: 'L2.1', employment: 'casual', hoursByWindow: { wd: 7, sat: 8 }, sleepovers: 1 }).wage;
  const dana = shiftCost({ level: 'L2.1', employment: 'perm', hoursByWindow: { wd: 14 } }).wage;
  const v1 = workerHourly('L2.1', 'casual', 'wd') * 0.25;
  const v2 = workerHourly('L2.1', 'casual', 'sun') * (65 / 60);

  it('Sam wage 733.88', () => expect(sam).toBeCloseTo(733.88, 2));
  it('Alex base 886.88', () => expect(alexBase).toBeCloseTo(886.88, 2));
  it('Dana 507.08', () => expect(dana).toBeCloseTo(507.08, 2));
  it('variance v1 +11.32', () => expect(Math.abs(v1 - 11.32)).toBeLessThan(0.005));
  it('variance v2 +88.28', () => expect(Math.abs(v2 - 88.28)).toBeLessThan(0.01));
  it('gross after variances 2227.44', () =>
    expect(Math.abs(sam + alexBase + dana + v1 + v2 - 2227.44)).toBeLessThan(0.02));
});

describe('reconciliation prototype (house week, RoC v3)', () => {
  const slpShare = RATES.ndis.sleepoverEach / 3;
  const mt = shiftRevenue({ hoursByWindow: { wd: 5 * (2 + 11 / 3) - 1 / 3, eve: 5 * (2 / 3), sat: 2 + 13 / 3, sun: 2 + 13 / 3 + 22 / 60 } }) + 7 * slpShare;
  const dh = shiftRevenue({ hoursByWindow: { wd: 5 * (1 + 11 / 3) - 1 / 3 - (9 + 1 / 3), eve: 5 * (2 / 3) - 4 / 3, sat: 1 + 13 / 3, sun: 1 + 13 / 3 + 22 / 60 } }) + 5 * slpShare
    + shiftRevenue({ hoursByWindow: { wd: 9 + 1 / 3, eve: 4 / 3 } }) + 2 * slpShare; // IRSS lines
  const lb = shiftRevenue({ hoursByWindow: { wd: 5 * (1 + 11 / 3) - 1 / 3, eve: 5 * (2 / 3), sat: 1 + 13 / 3, sun: 1 + 13 / 3 + 21 / 60 } }) + 7 * slpShare;

  it('Maria 4608.19', () => expect(Math.abs(mt - 4608.19)).toBeLessThan(0.02));
  it('house total 12612.46', () => expect(Math.abs(mt + dh + lb - 12612.46)).toBeLessThan(0.03));
  it('active-hour claim 144.63', () =>
    expect(Math.abs(shiftRevenue({ sleepActiveHours: 65 / 60, sleepActiveWindow: 'sun' }) - 144.63)).toBeLessThan(0.01));
});

describe('helpers and format law', () => {
  it('HHMM 28:00', () => expect(decimalToHHMM(5 * (2 + 11 / 3) - 1 / 3)).toBe('28:00'));
  it('HHMM 9:20', () => expect(decimalToHHMM(9 + 1 / 3)).toBe('9:20'));
  it('split 65min/3 = 22/22/21', () => expect(splitMinutes(65, 3)).toEqual([22, 22, 21]));
  it('BPR has exactly 16 columns', () => expect(RATES.ndis.bpr.columns.length).toBe(16));
  it('BPR ends with ABN of Support Provider', () =>
    expect(RATES.ndis.bpr.columns[15]).toBe('ABN of Support Provider'));
  it('sleepover allowance = 4.9% of the standard weekly rate 1283.10', () =>
    expect(Math.abs(RATES.schads.sleepoverAllowance - 1283.10 * 0.049)).toBeLessThan(0.005));
});

describe('Securing Act claim window (Act No. 66 of 2026)', () => {
  it('supports delivered before 1 Dec 2026 keep the 730-day window', () => {
    expect(claimWindowDaysFor('2026-11-30')).toBe(730);
  });
  it('supports delivered from 1 Dec 2026 get the 90-day window', () => {
    expect(claimWindowDaysFor('2026-12-01')).toBe(90);
    expect(claimWindowDaysFor('2027-03-15')).toBe(90);
  });
});
