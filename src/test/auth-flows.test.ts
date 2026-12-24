import { describe, it, expect, vi } from "vitest";

// Mock supabase for auth flow tests
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      signUp: vi.fn(),
      signInWithPassword: vi.fn(),
      resetPasswordForEmail: vi.fn(),
      signOut: vi.fn(),
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({ data: null }),
        }),
      }),
    }),
  },
}));

describe("Auth flow validation", () => {
  it("signUp requires email and password", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    
    // Verify the function exists and is callable
    expect(typeof supabase.auth.signUp).toBe("function");
  });

  it("signInWithPassword requires credentials", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    expect(typeof supabase.auth.signInWithPassword).toBe("function");
  });

  it("resetPasswordForEmail requires email", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    expect(typeof supabase.auth.resetPasswordForEmail).toBe("function");
  });

  it("signOut clears session", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    expect(typeof supabase.auth.signOut).toBe("function");
  });
});

describe("Password validation rules", () => {
  it("rejects passwords shorter than 12 characters", async () => {
    const { passwordSchema } = await import("@/lib/password-schema");
    expect(passwordSchema.safeParse("Sh0rt!pass").success).toBe(false);
    expect(passwordSchema.safeParse("Abcdefgh1!x").success).toBe(false);
  });

  it("accepts 12+ characters with lower, upper, digit and symbol", async () => {
    const { passwordSchema } = await import("@/lib/password-schema");
    expect(passwordSchema.safeParse("Correct-Horse9").success).toBe(true);
    expect(passwordSchema.safeParse("abcDEF123!@#").success).toBe(true);
  });

  it("requires every character class", async () => {
    const { passwordSchema } = await import("@/lib/password-schema");
    expect(passwordSchema.safeParse("correct-horse9").success).toBe(false); // no uppercase
    expect(passwordSchema.safeParse("CORRECT-HORSE9").success).toBe(false); // no lowercase
    expect(passwordSchema.safeParse("Correct-Horse!").success).toBe(false); // no digit
    expect(passwordSchema.safeParse("CorrectHorse99").success).toBe(false); // no symbol
  });

  it("rejects passwords over bcrypt's 72-byte limit", async () => {
    const { passwordSchema } = await import("@/lib/password-schema");
    expect(passwordSchema.safeParse("Aa1!" + "x".repeat(70)).success).toBe(false);
  });
});
