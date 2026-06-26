import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// In-memory rate limit store (resets per cold start — suitable for edge)
const windowMs = 60_000;
const limits: Record<string, { max: number }> = {
  auth: { max: 20 },
  default: { max: 100 },
};

const store = new Map<string, { count: number; resetAt: number }>();

function isRateLimited(key: string, category: string): { limited: boolean; remaining: number } {
  const now = Date.now();
  const limit = limits[category] || limits.default;
  const entry = store.get(key);

  if (!entry || now > entry.resetAt) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return { limited: false, remaining: limit.max - 1 };
  }

  entry.count++;
  if (entry.count > limit.max) {
    return { limited: true, remaining: 0 };
  }
  return { limited: false, remaining: limit.max - entry.count };
}

// Cleanup stale entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (now > entry.resetAt) store.delete(key);
  }
}, 5 * 60_000);

serveWithSentry("rate-limit", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { action, identifier } = await req.json();
    const category = ["login", "signup", "password_reset", "demo_request"].includes(action) ? "auth" : "default";
    const key = `${category}:${identifier || "anonymous"}`;
    const { limited, remaining } = isRateLimited(key, category);

    return new Response(
      JSON.stringify({ allowed: !limited, remaining }),
      {
        status: limited ? 429 : 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch {
    return new Response(
      JSON.stringify({ allowed: true, remaining: 100 }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
