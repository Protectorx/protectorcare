import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock supabase — we're testing logic, not the DB
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      insert: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      single: vi.fn().mockResolvedValue({ data: null, error: null }),
    }),
  },
}));

// ─── NDIS Support Category codes ─────────────────────────────────────────────
// These are the real NDIS support categories used in claims
const NDIS_SUPPORT_CATEGORIES = {
  DAILY_ACTIVITIES: "01",          // Assistance with Daily Life
  TRANSPORT: "02",                  // Transport
  CONSUMABLES: "03",               // Consumables
  ASSISTANCE_WITH_SOCIAL: "04",   // Assistance with Social, Economic and Community Participation
  SUPPORT_COORDINATION: "07",      // Support Coordination
  IMPROVED_LIVING_ARRANGEMENTS: "09",
  INCREASED_SOCIAL_PARTICIPATION: "10",
  IMPROVED_HEALTH_WELLBEING: "11",
  IMPROVED_LEARNING: "12",
  IMPROVED_LIFE_CHOICES: "13",
  IMPROVED_DAILY_LIVING: "14",    // Improved Daily Living
  IMPROVED_RELATIONSHIPS: "15",
  IMPROVED_CAPACITY_EMPLOYMENT: "16",
} as const;

// ─── Claim validation logic (pure functions extracted for testing) ─────────────

interface NDISClaimLine {
  support_category: string;
  support_item_number: string;
  quantity: number;
  unit_price: number;
  gst_code: string;
  claim_reference: string;
  participant_ndis_number: string;
  service_date: string;
}

function validateClaimLine(line: NDISClaimLine): string[] {
  const errors: string[] = [];

  if (!line.participant_ndis_number || !/^\d{9}$/.test(line.participant_ndis_number)) {
    errors.push("Invalid NDIS number — must be 9 digits");
  }
  if (!line.support_category || !Object.values(NDIS_SUPPORT_CATEGORIES).includes(line.support_category as any)) {
    errors.push("Invalid support category code");
  }
  if (!line.support_item_number || line.support_item_number.length < 5) {
    errors.push("Support item number required (min 5 chars)");
  }
  if (line.quantity <= 0) {
    errors.push("Quantity must be greater than 0");
  }
  if (line.unit_price <= 0) {
    errors.push("Unit price must be greater than 0");
  }
  if (!["P1", "P2", "NFP"].includes(line.gst_code)) {
    errors.push("GST code must be P1 (taxable), P2 (GST-free), or NFP (not-for-profit)");
  }
  if (!line.service_date || !/^\d{4}-\d{2}-\d{2}$/.test(line.service_date)) {
    errors.push("Service date must be in YYYY-MM-DD format");
  }
  const serviceDate = new Date(line.service_date);
  const today = new Date();
  if (serviceDate > today) {
    errors.push("Service date cannot be in the future");
  }

  return errors;
}

function calculateClaimTotal(lines: NDISClaimLine[]): number {
  return lines.reduce((sum, line) => sum + (line.quantity * line.unit_price), 0);
}

function groupClaimsByCategory(lines: NDISClaimLine[]): Record<string, NDISClaimLine[]> {
  return lines.reduce((groups, line) => {
    const cat = line.support_category;
    if (!groups[cat]) groups[cat] = [];
    groups[cat].push(line);
    return groups;
  }, {} as Record<string, NDISClaimLine[]>);
}

function isWithinClaimWindow(serviceDate: string, claimDate: string, maxDaysBack: number = 90): boolean {
  const service = new Date(serviceDate);
  const claim = new Date(claimDate);
  const diffMs = claim.getTime() - service.getTime();
  const diffDays = diffMs / (1000 * 60 * 60 * 24);
  return diffDays >= 0 && diffDays <= maxDaysBack;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

const VALID_LINE: NDISClaimLine = {
  support_category: "01",
  support_item_number: "01_011_0107_1_1",
  quantity: 2.5,
  unit_price: 67.56,
  gst_code: "P2",
  claim_reference: "CLAIM-2025-001",
  participant_ndis_number: "430456789",
  service_date: "2025-04-15",
};

describe("validateClaimLine — valid claim", () => {
  it("returns no errors for a valid claim line", () => {
    const errors = validateClaimLine(VALID_LINE);
    expect(errors).toHaveLength(0);
  });
});

describe("validateClaimLine — NDIS number validation", () => {
  it("rejects NDIS number shorter than 9 digits", () => {
    const errors = validateClaimLine({ ...VALID_LINE, participant_ndis_number: "12345678" });
    expect(errors.some(e => e.includes("NDIS number"))).toBe(true);
  });

  it("rejects NDIS number with non-digits", () => {
    const errors = validateClaimLine({ ...VALID_LINE, participant_ndis_number: "43045678A" });
    expect(errors.some(e => e.includes("NDIS number"))).toBe(true);
  });

  it("accepts a valid 9-digit NDIS number", () => {
    const errors = validateClaimLine({ ...VALID_LINE, participant_ndis_number: "430456789" });
    expect(errors.filter(e => e.includes("NDIS number"))).toHaveLength(0);
  });
});

describe("validateClaimLine — support category", () => {
  it("rejects invalid support category codes", () => {
    const errors = validateClaimLine({ ...VALID_LINE, support_category: "99" });
    expect(errors.some(e => e.includes("support category"))).toBe(true);
  });

  it("accepts all valid NDIS support category codes", () => {
    Object.values(NDIS_SUPPORT_CATEGORIES).forEach(code => {
      const errors = validateClaimLine({ ...VALID_LINE, support_category: code });
      expect(errors.filter(e => e.includes("support category"))).toHaveLength(0);
    });
  });
});

describe("validateClaimLine — quantity and price", () => {
  it("rejects zero quantity", () => {
    const errors = validateClaimLine({ ...VALID_LINE, quantity: 0 });
    expect(errors.some(e => e.includes("Quantity"))).toBe(true);
  });

  it("rejects negative quantity", () => {
    const errors = validateClaimLine({ ...VALID_LINE, quantity: -1 });
    expect(errors.some(e => e.includes("Quantity"))).toBe(true);
  });

  it("rejects zero unit price", () => {
    const errors = validateClaimLine({ ...VALID_LINE, unit_price: 0 });
    expect(errors.some(e => e.includes("Unit price"))).toBe(true);
  });
});

describe("validateClaimLine — GST codes", () => {
  it("accepts P1 (GST taxable)", () => {
    const errors = validateClaimLine({ ...VALID_LINE, gst_code: "P1" });
    expect(errors.filter(e => e.includes("GST"))).toHaveLength(0);
  });

  it("accepts P2 (GST-free, most NDIS supports)", () => {
    const errors = validateClaimLine({ ...VALID_LINE, gst_code: "P2" });
    expect(errors.filter(e => e.includes("GST"))).toHaveLength(0);
  });

  it("rejects invalid GST codes", () => {
    const errors = validateClaimLine({ ...VALID_LINE, gst_code: "P9" });
    expect(errors.some(e => e.includes("GST"))).toBe(true);
  });
});

describe("validateClaimLine — service date", () => {
  it("rejects future service dates", () => {
    const future = new Date();
    future.setDate(future.getDate() + 10);
    const errors = validateClaimLine({ ...VALID_LINE, service_date: future.toISOString().split("T")[0] });
    expect(errors.some(e => e.includes("future"))).toBe(true);
  });

  it("rejects invalid date format", () => {
    const errors = validateClaimLine({ ...VALID_LINE, service_date: "15/04/2025" });
    expect(errors.some(e => e.includes("YYYY-MM-DD"))).toBe(true);
  });
});

describe("calculateClaimTotal", () => {
  it("calculates total for a single line item correctly", () => {
    const total = calculateClaimTotal([{ ...VALID_LINE, quantity: 2.5, unit_price: 67.56 }]);
    expect(total).toBeCloseTo(168.90, 2);
  });

  it("sums multiple line items", () => {
    const lines = [
      { ...VALID_LINE, quantity: 2.0, unit_price: 67.56 },
      { ...VALID_LINE, quantity: 1.0, unit_price: 45.00, support_category: "07" },
    ];
    const total = calculateClaimTotal(lines);
    expect(total).toBeCloseTo(2 * 67.56 + 45.00, 2);
  });

  it("returns 0 for empty claim", () => {
    expect(calculateClaimTotal([])).toBe(0);
  });
});

describe("groupClaimsByCategory", () => {
  it("groups lines by support category", () => {
    const lines = [
      { ...VALID_LINE, support_category: "01" },
      { ...VALID_LINE, support_category: "07" },
      { ...VALID_LINE, support_category: "01" },
    ];
    const groups = groupClaimsByCategory(lines);
    expect(groups["01"]).toHaveLength(2);
    expect(groups["07"]).toHaveLength(1);
  });
});

describe("isWithinClaimWindow", () => {
  it("allows a claim made the same day as service", () => {
    expect(isWithinClaimWindow("2025-04-15", "2025-04-15")).toBe(true);
  });

  it("allows a claim made within 90 days", () => {
    expect(isWithinClaimWindow("2025-01-15", "2025-04-10")).toBe(true);
  });

  it("rejects a claim more than 90 days after service", () => {
    expect(isWithinClaimWindow("2024-12-01", "2025-04-15")).toBe(false);
  });

  it("rejects a claim with service date after claim date", () => {
    expect(isWithinClaimWindow("2025-04-20", "2025-04-15")).toBe(false);
  });
});
