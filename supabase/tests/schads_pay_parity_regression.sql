-- SCHADS server port parity (20260929050000_payroll_lock_server_pay). Runs in CI against a database
-- built from migrations; read-only (pure functions), wrapped in a rolled-back transaction anyway.
--
-- The fixtures below are GENERATED from the TypeScript engine (src/lib/schads-engine.ts) by
-- src/test/schads-parity.test.ts, which also fails if they drift from what the TS engine computes.
-- Regenerate with: UPDATE_SCHADS_FIXTURES=1 npx vitest run src/test/schads-parity.test.ts
--
-- Pins:
--   C  _schads_calc_pay                 == calculateSchadsPay            (every numeric field within 1c)
--   S  _schads_calc_sleepover_by_date   == calculateSleepoverPayByDate
--   B  _schads_sleepover_bands_by_date  == computeSleepoverActiveBandsByDate (tenant tz = the fixture tz)
--   D  _schads_day_type                 == getDayType
--   L  _schads_band_minutes             == computeLoadingMinutes

\set ON_ERROR_STOP on
begin;

do $parity$
declare
  fx jsonb :=
-- BEGIN SCHADS FIXTURES
$fx${
 "tz": "Australia/Sydney",
 "calc": [
  {
   "name": "weekday day shift",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 7.5,
   "dayType": "weekday",
   "start": "09:00:00",
   "end": "17:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 35.12,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 7.5,
    "overtimeHours": 0,
    "loadingAmount": 0,
    "overtimeAmount": 0,
    "allowanceAmount": 0,
    "basePay": 263.4,
    "totalPay": 263.4,
    "schadsLevel": 2,
    "paidHours": 7.5,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "weekday into evening with overtime",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 8,
   "dayType": "weekday",
   "start": "14:00:00",
   "end": "22:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 35.12,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 7.6,
    "overtimeHours": 0.4,
    "loadingAmount": 16.682,
    "overtimeAmount": 21.072,
    "allowanceAmount": 0,
    "basePay": 266.912,
    "totalPay": 304.67,
    "schadsLevel": 2,
    "paidHours": 8,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "saturday overnight",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 8,
   "dayType": "saturday",
   "start": "22:00:00",
   "end": "06:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 52.68,
    "penaltyMultiplier": 1.5,
    "penaltyType": "saturday",
    "normalHours": 7.6,
    "overtimeHours": 0.4,
    "loadingAmount": 38.3686,
    "overtimeAmount": 21.072,
    "allowanceAmount": 0,
    "basePay": 400.368,
    "totalPay": 459.81,
    "schadsLevel": 2,
    "paidHours": 8,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "public holiday overnight (no loadings)",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 8,
   "dayType": "public_holiday",
   "start": "22:00:00",
   "end": "06:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 87.8,
    "penaltyMultiplier": 2.5,
    "penaltyType": "public_holiday",
    "normalHours": 7.6,
    "overtimeHours": 0.4,
    "loadingAmount": 0,
    "overtimeAmount": 21.072,
    "allowanceAmount": 0,
    "basePay": 667.28,
    "totalPay": 688.35,
    "schadsLevel": 2,
    "paidHours": 8,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "saturday ending at midnight (no loadings)",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 8,
   "dayType": "saturday",
   "start": "16:00:00",
   "end": "00:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 52.68,
    "penaltyMultiplier": 1.5,
    "penaltyType": "saturday",
    "normalHours": 7.6,
    "overtimeHours": 0.4,
    "loadingAmount": 0,
    "overtimeAmount": 21.072,
    "allowanceAmount": 0,
    "basePay": 400.368,
    "totalPay": 421.44,
    "schadsLevel": 2,
    "paidHours": 8,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "sunday short shift (minimum engagement)",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 1.5,
   "dayType": "sunday",
   "start": "10:00:00",
   "end": "11:30:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 70.24,
    "penaltyMultiplier": 2,
    "penaltyType": "sunday",
    "normalHours": 1.5,
    "overtimeHours": 0,
    "loadingAmount": 0,
    "overtimeAmount": 0,
    "allowanceAmount": 0,
    "basePay": 105.36,
    "totalPay": 140.48,
    "schadsLevel": 2,
    "paidHours": 2,
    "minEngagementTopUpHours": 0.5,
    "minEngagementTopUpAmount": 35.12
   }
  },
  {
   "name": "public holiday long shift (OT ladder)",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 12,
   "dayType": "public_holiday",
   "start": "08:00:00",
   "end": "20:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 87.8,
    "penaltyMultiplier": 2.5,
    "penaltyType": "public_holiday",
    "normalHours": 7.6,
    "overtimeHours": 4.4,
    "loadingAmount": 0,
    "overtimeAmount": 273.936,
    "allowanceAmount": 0,
    "basePay": 667.28,
    "totalPay": 941.22,
    "schadsLevel": 2,
    "paidHours": 12,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "casual on a permanent row (additive 25%)",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 5,
   "dayType": "weekday",
   "start": "18:00:00",
   "end": "23:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": true,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 43.9,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 5,
    "overtimeHours": 0,
    "loadingAmount": 21.95,
    "overtimeAmount": 0,
    "allowanceAmount": 0,
    "basePay": 219.5,
    "totalPay": 241.45,
    "schadsLevel": 2,
    "paidHours": 5,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "casual award row (loading embedded)",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "casual",
    "base_hourly_rate": 43.9,
    "saturday_multiplier": 1.2,
    "sunday_multiplier": 1.6,
    "public_holiday_multiplier": 2,
    "evening_loading": 0.1,
    "night_loading": 0.12,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 8,
   "dayType": "saturday",
   "start": "07:00:00",
   "end": "15:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": true,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 43.9,
    "effectiveRate": 52.68,
    "penaltyMultiplier": 1.2,
    "penaltyType": "saturday",
    "normalHours": 7.6,
    "overtimeHours": 0.4,
    "loadingAmount": 0,
    "overtimeAmount": 26.34,
    "allowanceAmount": 0,
    "basePay": 400.368,
    "totalPay": 426.71,
    "schadsLevel": 2,
    "paidHours": 8,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "broken shift flag",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 4,
   "dayType": "weekday",
   "start": "06:00:00",
   "end": "10:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": true,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 35.12,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 4,
    "overtimeHours": 0,
    "loadingAmount": 0,
    "overtimeAmount": 0,
    "allowanceAmount": 21.81,
    "basePay": 140.48,
    "totalPay": 162.29,
    "schadsLevel": 2,
    "paidHours": 4,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "unpaid break (worked < span)",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 7,
   "dayType": "weekday",
   "start": "09:00:00",
   "end": "17:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 35.12,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 7,
    "overtimeHours": 0,
    "loadingAmount": 0,
    "overtimeAmount": 0,
    "allowanceAmount": 0,
    "basePay": 245.84,
    "totalPay": 245.84,
    "schadsLevel": 2,
    "paidHours": 7,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "start equals end (24h span)",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 10,
   "dayType": "weekday",
   "start": "00:00:00",
   "end": "00:00:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 35.12,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 7.6,
    "overtimeHours": 2.4,
    "loadingAmount": 18.3502,
    "overtimeAmount": 133.456,
    "allowanceAmount": 0,
    "basePay": 266.912,
    "totalPay": 418.72,
    "schadsLevel": 2,
    "paidHours": 10,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "sleepover flag on the span calc",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 1,
   "dayType": "weekday",
   "start": "22:00:00",
   "end": "07:00:00",
   "std": 7.6,
   "sleepover": true,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 35.12,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 1,
    "overtimeHours": 0,
    "loadingAmount": 4.487556,
    "overtimeAmount": 0,
    "allowanceAmount": 60.02,
    "basePay": 35.12,
    "totalPay": 99.63,
    "schadsLevel": 2,
    "paidHours": 1,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "casual quarter hour",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 0.25,
   "dayType": "weekday",
   "start": "12:00:00",
   "end": "12:15:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": true,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 43.9,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 0.25,
    "overtimeHours": 0,
    "loadingAmount": 0,
    "overtimeAmount": 0,
    "allowanceAmount": 0,
    "basePay": 10.975,
    "totalPay": 87.8,
    "schadsLevel": 2,
    "paidHours": 2,
    "minEngagementTopUpHours": 1.75,
    "minEngagementTopUpAmount": 76.83
   }
  },
  {
   "name": "early morning night band",
   "rate": {
    "classification_level": 4,
    "pay_point": 1,
    "stream": "home_care_disability",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 41.07,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 5.25,
   "dayType": "weekday",
   "start": "00:30:00",
   "end": "05:45:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 41.07,
    "effectiveRate": 41.07,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 5.25,
    "overtimeHours": 0,
    "loadingAmount": 32.342625,
    "overtimeAmount": 0,
    "allowanceAmount": 0,
    "basePay": 215.6175,
    "totalPay": 247.96,
    "schadsLevel": 4,
    "paidHours": 5.25,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "evening overtime on sunday, level 4",
   "rate": {
    "classification_level": 4,
    "pay_point": 1,
    "stream": "home_care_disability",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 41.07,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 9.6,
   "dayType": "sunday",
   "start": "13:00:00",
   "end": "22:36:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 41.07,
    "effectiveRate": 82.14,
    "penaltyMultiplier": 2,
    "penaltyType": "sunday",
    "normalHours": 7.6,
    "overtimeHours": 2,
    "loadingAmount": 0,
    "overtimeAmount": 123.21,
    "allowanceAmount": 0,
    "basePay": 624.264,
    "totalPay": 747.47,
    "schadsLevel": 4,
    "paidHours": 9.6,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "minute-precision times",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "worked": 3.4,
   "dayType": "weekday",
   "start": "17:13:00",
   "end": "20:37:00",
   "std": 7.6,
   "sleepover": false,
   "broken": false,
   "casual": false,
   "casualLoading": 0.25,
   "minEng": 2,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 35.12,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 3.4,
    "overtimeHours": 0,
    "loadingAmount": 11.487167,
    "overtimeAmount": 0,
    "allowanceAmount": 0,
    "basePay": 119.408,
    "totalPay": 130.9,
    "schadsLevel": 2,
    "paidHours": 3.4,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  }
 ],
 "sleepover": [
  {
   "name": "undisturbed night",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "bands": {},
   "holidays": [],
   "casual": false,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 35.12,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 0,
    "overtimeHours": 0,
    "loadingAmount": 0,
    "overtimeAmount": 0,
    "allowanceAmount": 60.02,
    "basePay": 0,
    "totalPay": 60.02,
    "schadsLevel": 2,
    "paidHours": 0,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "active across midnight saturday to sunday",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "bands": {
    "2026-09-26": {
     "nightHours": 0,
     "eveningHours": 0.75,
     "normalHours": 0,
     "totalHours": 0.75
    },
    "2026-09-27": {
     "nightHours": 1.5,
     "eveningHours": 0,
     "normalHours": 0,
     "totalHours": 1.5
    }
   },
   "holidays": [],
   "casual": false,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 64.39,
    "penaltyMultiplier": 1.5,
    "penaltyType": "saturday",
    "normalHours": 2.25,
    "overtimeHours": 0,
    "loadingAmount": 0,
    "overtimeAmount": 0,
    "allowanceAmount": 60.02,
    "basePay": 144.87,
    "totalPay": 204.89,
    "schadsLevel": 2,
    "paidHours": 2.25,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "night into a public holiday, casual on a permanent row",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "full_time_part_time",
    "base_hourly_rate": 35.12,
    "saturday_multiplier": 1.5,
    "sunday_multiplier": 2,
    "public_holiday_multiplier": 2.5,
    "evening_loading": 0.125,
    "night_loading": 0.15,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "bands": {
    "2026-12-24": {
     "nightHours": 0,
     "eveningHours": 1.17,
     "normalHours": 0,
     "totalHours": 1.17
    },
    "2026-12-25": {
     "nightHours": 0.33,
     "eveningHours": 0,
     "normalHours": 0,
     "totalHours": 0.33
    }
   },
   "holidays": [
    "2026-12-25"
   ],
   "casual": true,
   "expected": {
    "baseRate": 35.12,
    "effectiveRate": 55.49,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 1.5,
    "overtimeHours": 0,
    "loadingAmount": 5.14,
    "overtimeAmount": 0,
    "allowanceAmount": 60.02,
    "basePay": 83.23,
    "totalPay": 148.39,
    "schadsLevel": 2,
    "paidHours": 1.5,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  },
  {
   "name": "casual award row, weekday",
   "rate": {
    "classification_level": 2,
    "pay_point": 3,
    "stream": "sacs",
    "employment_type": "casual",
    "base_hourly_rate": 43.9,
    "saturday_multiplier": 1.2,
    "sunday_multiplier": 1.6,
    "public_holiday_multiplier": 2,
    "evening_loading": 0.1,
    "night_loading": 0.12,
    "overtime_first_2h_multiplier": 1.5,
    "overtime_after_2h_multiplier": 2,
    "sleepover_allowance": 60.02,
    "broken_shift_allowance": 21.81,
    "broken_shift_allowance_2br": 28.87
   },
   "bands": {
    "2026-09-29": {
     "nightHours": 2.25,
     "eveningHours": 0,
     "normalHours": 0.5,
     "totalHours": 2.75
    }
   },
   "holidays": [],
   "casual": true,
   "expected": {
    "baseRate": 43.9,
    "effectiveRate": 43.9,
    "penaltyMultiplier": 1,
    "penaltyType": "weekday",
    "normalHours": 2.75,
    "overtimeHours": 0,
    "loadingAmount": 11.85,
    "overtimeAmount": 0,
    "allowanceAmount": 60.02,
    "basePay": 120.73,
    "totalPay": 192.6,
    "schadsLevel": 2,
    "paidHours": 2.75,
    "minEngagementTopUpHours": 0,
    "minEngagementTopUpAmount": 0
   }
  }
 ],
 "bands": [
  {
   "name": "across local midnight",
   "periods": [
    {
     "start_ts": "2026-09-26T23:15:00+10:00",
     "end_ts": "2026-09-27T01:45:00+10:00"
    }
   ],
   "expected": {
    "2026-09-26": {
     "nightHours": 0,
     "eveningHours": 0.75,
     "normalHours": 0,
     "totalHours": 0.75
    },
    "2026-09-27": {
     "nightHours": 1.75,
     "eveningHours": 0,
     "normalHours": 0,
     "totalHours": 1.75
    }
   }
  },
  {
   "name": "open period ignored, sub-minute blip ignored, seconds truncated",
   "periods": [
    {
     "start_ts": "2026-09-28T02:10:40+10:00",
     "end_ts": "2026-09-28T02:55:20+10:00"
    },
    {
     "start_ts": "2026-09-28T03:00:10+10:00",
     "end_ts": "2026-09-28T03:00:50+10:00"
    },
    {
     "start_ts": "2026-09-28T04:00:00+10:00",
     "end_ts": null
    }
   ],
   "expected": {
    "2026-09-28": {
     "nightHours": 0.75,
     "eveningHours": 0,
     "normalHours": 0,
     "totalHours": 0.75
    }
   }
  },
  {
   "name": "evening and night pieces",
   "periods": [
    {
     "start_ts": "2026-09-29T20:00:00+10:00",
     "end_ts": "2026-09-29T21:30:00+10:00"
    },
    {
     "start_ts": "2026-09-30T05:30:00+10:00",
     "end_ts": "2026-09-30T06:30:00+10:00"
    }
   ],
   "expected": {
    "2026-09-29": {
     "nightHours": 0,
     "eveningHours": 1.5,
     "normalHours": 0,
     "totalHours": 1.5
    },
    "2026-09-30": {
     "nightHours": 0.5,
     "eveningHours": 0,
     "normalHours": 0.5,
     "totalHours": 1
    }
   }
  },
  {
   "name": "whole day piece",
   "periods": [
    {
     "start_ts": "2026-09-30T23:30:00+10:00",
     "end_ts": "2026-10-02T00:30:00+10:00"
    }
   ],
   "expected": {
    "2026-09-30": {
     "nightHours": 0,
     "eveningHours": 0.5,
     "normalHours": 0,
     "totalHours": 0.5
    },
    "2026-10-01": {
     "nightHours": 6,
     "eveningHours": 6,
     "normalHours": 12,
     "totalHours": 24
    },
    "2026-10-02": {
     "nightHours": 0.5,
     "eveningHours": 0,
     "normalHours": 0,
     "totalHours": 0.5
    }
   }
  },
  {
   "name": "DST start (wall clock minutes)",
   "periods": [
    {
     "start_ts": "2026-10-04T01:30:00+10:00",
     "end_ts": "2026-10-04T04:00:00+11:00"
    }
   ],
   "expected": {
    "2026-10-04": {
     "nightHours": 2.5,
     "eveningHours": 0,
     "normalHours": 0,
     "totalHours": 2.5
    }
   }
  }
 ],
 "dayType": [
  {
   "date": "2026-09-26",
   "holidays": [],
   "expected": "saturday"
  },
  {
   "date": "2026-09-27",
   "holidays": [],
   "expected": "sunday"
  },
  {
   "date": "2026-09-28",
   "holidays": [],
   "expected": "weekday"
  },
  {
   "date": "2026-12-25",
   "holidays": [
    "2026-12-25"
   ],
   "expected": "public_holiday"
  },
  {
   "date": "2026-12-26",
   "holidays": [
    "2026-12-25",
    "2026-12-26"
   ],
   "expected": "public_holiday"
  },
  {
   "date": "2027-01-01",
   "holidays": [
    "2026-12-25"
   ],
   "expected": "weekday"
  }
 ],
 "loading": [
  {
   "start": "09:00",
   "end": "17:00",
   "expected": {
    "nightMinutes": 0,
    "eveningMinutes": 0,
    "normalMinutes": 480
   }
  },
  {
   "start": "22:00",
   "end": "06:00",
   "expected": {
    "nightMinutes": 360,
    "eveningMinutes": 120,
    "normalMinutes": 0
   }
  },
  {
   "start": "05:30:00",
   "end": "18:30:00",
   "expected": {
    "nightMinutes": 30,
    "eveningMinutes": 30,
    "normalMinutes": 720
   }
  },
  {
   "start": "00:00",
   "end": "00:00",
   "expected": {
    "nightMinutes": 360,
    "eveningMinutes": 360,
    "normalMinutes": 720
   }
  },
  {
   "start": "18:00",
   "end": "24:00",
   "expected": {
    "nightMinutes": 0,
    "eveningMinutes": 360,
    "normalMinutes": 0
   }
  },
  {
   "start": "23:59",
   "end": "00:01",
   "expected": {
    "nightMinutes": 1,
    "eveningMinutes": 1,
    "normalMinutes": 0
   }
  }
 ]
}$fx$
-- END SCHADS FIXTURES
  ;
  c jsonb; r jsonb; k text; v_hol date[]; v_n int; v_e int; v_o int;
  fails text := ''; n_checked int := 0;
begin
  if jsonb_typeof(fx->'calc') is distinct from 'array' then raise exception 'parity fixtures missing'; end if;

  -- C: span calculation
  for c in select x from jsonb_array_elements(fx->'calc') x loop
    r := public._schads_calc_pay(c->'rate', (c->>'worked')::numeric, c->>'dayType', c->>'start', c->>'end',
           (c->>'std')::numeric, (c->>'sleepover')::boolean, (c->>'broken')::boolean, (c->>'casual')::boolean,
           (c->>'casualLoading')::numeric, (c->>'minEng')::numeric);
    for k in select jsonb_object_keys(c->'expected') loop
      if jsonb_typeof(c->'expected'->k) = 'number' then
        if coalesce(abs((r->>k)::numeric - (c->'expected'->>k)::numeric) > 0.01, true) then
          fails := fails || coalesce(format('[C %s: %s sql=%s ts=%s] ', c->>'name', k, r->>k, c->'expected'->>k), '[schads_pay_parity_regression.sql:1162 failure (message had a NULL part)]');
        end if;
      elsif (r->>k) is distinct from (c->'expected'->>k) then
        fails := fails || coalesce(format('[C %s: %s sql=%s ts=%s] ', c->>'name', k, r->>k, c->'expected'->>k), '[schads_pay_parity_regression.sql:1165 failure (message had a NULL part)]');
      end if;
      n_checked := n_checked + 1;
    end loop;
  end loop;

  -- S: sleepover by date
  for c in select x from jsonb_array_elements(fx->'sleepover') x loop
    select coalesce(array_agg(h::date), '{}'::date[]) into v_hol from jsonb_array_elements_text(c->'holidays') h;
    r := public._schads_calc_sleepover_by_date(c->'rate', c->'bands', v_hol, (c->>'casual')::boolean, 0.25);
    for k in select jsonb_object_keys(c->'expected') loop
      if jsonb_typeof(c->'expected'->k) = 'number' then
        if coalesce(abs((r->>k)::numeric - (c->'expected'->>k)::numeric) > 0.01, true) then
          fails := fails || coalesce(format('[S %s: %s sql=%s ts=%s] ', c->>'name', k, r->>k, c->'expected'->>k), '[schads_pay_parity_regression.sql:1178 failure (message had a NULL part)]');
        end if;
      elsif (r->>k) is distinct from (c->'expected'->>k) then
        fails := fails || coalesce(format('[S %s: %s sql=%s ts=%s] ', c->>'name', k, r->>k, c->'expected'->>k), '[schads_pay_parity_regression.sql:1181 failure (message had a NULL part)]');
      end if;
      n_checked := n_checked + 1;
    end loop;
  end loop;

  -- B: device-logged periods -> bands per local date
  for c in select x from jsonb_array_elements(fx->'bands') x loop
    r := public._schads_sleepover_bands_by_date(c->'periods', fx->>'tz');
    if (select array_agg(x order by x) from jsonb_object_keys(r) x) is distinct from
       (select array_agg(x order by x) from jsonb_object_keys(c->'expected') x) then
      fails := fails || coalesce(format('[B %s: dates sql=%s ts=%s] ', c->>'name', r, c->'expected'), '[schads_pay_parity_regression.sql:1192 failure (message had a NULL part)]');
    else
      for k in select jsonb_object_keys(c->'expected') loop
        if coalesce(abs((r->k->>'nightHours')::numeric - (c->'expected'->k->>'nightHours')::numeric) > 0.001
           or abs((r->k->>'eveningHours')::numeric - (c->'expected'->k->>'eveningHours')::numeric) > 0.001
           or abs((r->k->>'normalHours')::numeric - (c->'expected'->k->>'normalHours')::numeric) > 0.001
           or abs((r->k->>'totalHours')::numeric - (c->'expected'->k->>'totalHours')::numeric) > 0.001, true) then
          fails := fails || coalesce(format('[B %s %s: sql=%s ts=%s] ', c->>'name', k, r->k, c->'expected'->k), '[schads_pay_parity_regression.sql:1199 failure (message had a NULL part)]');
        end if;
        n_checked := n_checked + 1;
      end loop;
    end if;
  end loop;

  -- D: day type
  for c in select x from jsonb_array_elements(fx->'dayType') x loop
    select coalesce(array_agg(h::date), '{}'::date[]) into v_hol from jsonb_array_elements_text(c->'holidays') h;
    if public._schads_day_type((c->>'date')::date, v_hol) is distinct from c->>'expected' then
      fails := fails || coalesce(format('[D %s: sql=%s ts=%s] ', c->>'date', public._schads_day_type((c->>'date')::date, v_hol), c->>'expected'), '[schads_pay_parity_regression.sql:1210 failure (message had a NULL part)]');
    end if;
    n_checked := n_checked + 1;
  end loop;

  -- L: loading-band minutes
  for c in select x from jsonb_array_elements(fx->'loading') x loop
    select b.night_minutes, b.evening_minutes, b.normal_minutes into v_n, v_e, v_o
      from public._schads_band_minutes(public._schads_hm_minutes(c->>'start'), public._schads_hm_minutes(c->>'end')) b;
    if v_n is distinct from (c->'expected'->>'nightMinutes')::int or v_e is distinct from (c->'expected'->>'eveningMinutes')::int
       or v_o is distinct from (c->'expected'->>'normalMinutes')::int then
      fails := fails || coalesce(format('[L %s-%s: sql=%s/%s/%s ts=%s] ', c->>'start', c->>'end', v_n, v_e, v_o, c->'expected'), '[schads_pay_parity_regression.sql:1221 failure (message had a NULL part)]');
    end if;
    n_checked := n_checked + 1;
  end loop;

  if fails is distinct from '' then raise exception 'SCHADS parity FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'SCHADS parity PASS (% comparisons)', n_checked;
end $parity$;

rollback;
