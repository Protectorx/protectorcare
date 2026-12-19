// The public price list document (`GET /functions/v1/ndis-price-catalogue`) for tests: 23 rows copied from the
// 2026-27 NDIS Support Catalogue (supabase/migrations/20260718250001_ndis_papl_catalogue_data.sql), in the
// endpoint's format.

export const COLUMNS = [
  "item_number", "item_name", "registration_group", "category", "unit", "quotable",
  "national", "remote", "very_remote", "effective_from", "version",
];

export const ROWS = [
  ["01_002_0107_1_1", "Assistance With Self-Care Activities - Standard - Weekday Night", "0107", "1", "H", false, 82.57, 115.6, 123.86, "2026-07-01", "2026-27"],
  ["01_003_0107_1_1", "Assistance From Live-In Carer", "0107", "1", "H", true, null, null, null, "2026-07-01", "2026-27"],
  ["01_004_0107_1_1", "Assistance with Personal Domestic Activities", "0107", "1", "H", false, 61.16, 85.62, 91.74, "2026-07-01", "2026-27"],
  ["01_011_0107_1_1", "Assistance With Self-Care Activities - Standard - Weekday Daytime", "0107", "1", "H", false, 73.58, 103.01, 110.37, "2026-07-01", "2026-27"],
  ["01_012_0107_1_1", "Assistance With Self-Care Activities - Standard - Public Holiday", "0107", "1", "H", false, 163.46, 228.84, 245.19, "2026-07-01", "2026-27"],
  ["01_013_0107_1_1", "Assistance With Self-Care Activities - Standard - Saturday", "0107", "1", "H", false, 103.54, 144.96, 155.31, "2026-07-01", "2026-27"],
  ["01_014_0107_1_1", "Assistance With Self-Care Activities - Standard - Sunday", "0107", "1", "H", false, 133.5, 186.9, 200.25, "2026-07-01", "2026-27"],
  ["01_015_0107_1_1", "Assistance With Self-Care Activities - Standard - Weekday Evening", "0107", "1", "H", false, 81.07, 113.5, 121.61, "2026-07-01", "2026-27"],
  ["01_020_0120_1_1", "House Cleaning And Other Household Activities", "0120", "1", "H", false, 60.1, 84.14, 90.15, "2026-07-01", "2026-27"],
  ["01_200_0115_1_1", "Short Term Accommodation - Standard - Weekday Daytime", "0115", "1", "H", false, 73.58, 103.01, 110.37, "2026-07-01", "2026-27"],
  ["01_400_0104_1_1", "Assistance With Self-Care Activities - High Intensity - Weekday Daytime", "0104", "1", "H", false, 79.6, 111.44, 119.4, "2026-07-01", "2026-27"],
  ["01_450_0107_1_1", "Intensive and Complex Behaviour Supports - Weekday Daytime", "0107", "1", "H", false, 79.6, 111.44, 119.4, "2026-07-01", "2026-27"],
  ["01_450_0115_1_1", "Intensive and Complex Behaviour Supports - Weekday Daytime", "0115", "1", "H", false, 79.6, 111.44, 119.4, "2026-07-01", "2026-27"],
  ["01_451_0107_1_1", "Intensive and Complex Behaviour Supports - Weekday Evening", "0107", "1", "H", false, 87.7, 122.78, 131.55, "2026-07-01", "2026-27"],
  ["01_606_0114_1_1", "Delivery of Health Supports by a Registered Nurse - Weekday Daytime", "0114", "1", "H", false, 128.05, 179.27, 192.08, "2026-07-01", "2026-27"],
  ["01_801_0115_1_1", "Assistance in Supported Independent Living - Standard - Weekday Daytime", "0115", "1", "H", false, 73.58, 103.01, 110.37, "2026-07-01", "2026-27"],
  ["01_821_0115_1_1", "Assistance in Supported Independent Living - Weekly", "0115", "1", "WK", false, null, null, null, "2026-07-01", "2026-27"],
  ["05_091203821_0103_1_2", "Shower Commode - Wheeled - High Intensity need", "0103", "5", "E", false, null, null, null, "2026-07-01", "2026-27"],
  ["14_034_0127_8_3", "Plan Management - Monthly Fee", "0127", "14", "MON", false, 104.45, 104.45, 104.45, "2026-07-03", "2026-27"],
  ["15_617_0128_1_3", "Therapy - Occupational Therapist - Direct Service", "0128", "15", "H", false, 193.99, 271.59, 290.99, "2026-07-01", "2026-27"],
  ["15_617_0128_1_3_TH", "Therapy - Occupational Therapist - Telehealth", "0128", "15", "H", false, 193.99, 271.59, 290.99, "2026-07-01", "2026-27"],
  ["15_617_0128_1_3_PT", "Therapy - Occupational Therapist - Provider Travel", "0128", "15", "H", false, 97, 135.8, 145.5, "2026-07-01", "2026-27"],
  ["15_622_0128_1_3", "Therapy - Speech Pathologist - Direct Service", "0128", "15", "H", false, 193.99, 271.59, 290.99, "2026-07-01", "2026-27"],
];

export const DOC = {
  as_of: "2026-12-20",
  price_lists: [{ version: "2026-27", source: "NDIS support catalogue 2026-27 (media/8038)", effective_from: "2026-07-01", items: ROWS.length }],
  categories: { "1": "Assistance with Daily Life (Includes SIL)", "5": "Assistive Technology", "14": "Improved Life Choices", "15": "Improved Daily Living Skills" },
  columns: COLUMNS,
  items: ROWS,
};

