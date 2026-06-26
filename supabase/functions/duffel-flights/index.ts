import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const DUFFEL_API = "https://api.duffel.com";
const MARKUP_RATE = 0.06; // 6% profit markup
const PLATFORM_FEE_RATE = 0.02; // 2% on operator fees

function applyMarkup(baseAmount: string): { marked: string; markup: string } {
  const base = parseFloat(baseAmount);
  const markup = Math.round(base * MARKUP_RATE * 100) / 100;
  return { marked: (base + markup).toFixed(2), markup: markup.toFixed(2) };
}

function applyPlatformFee(operatorFee: string): {
  total: string;
  platformFee: string;
} {
  const fee = parseFloat(operatorFee);
  const pf = Math.round(fee * PLATFORM_FEE_RATE * 100) / 100;
  return { total: (fee + pf).toFixed(2), platformFee: pf.toFixed(2) };
}

async function duffelRequest(
  path: string,
  method: string,
  body?: unknown
): Promise<Response> {
  const apiKey = Deno.env.get("DUFFEL_API_KEY");
  if (!apiKey) throw new Error("DUFFEL_API_KEY not configured");

  const opts: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Duffel-Version": "v2",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  };
  if (body) opts.body = JSON.stringify(body);
  return fetch(`${DUFFEL_API}${path}`, opts);
}

// Search flights via offer request
async function searchFlights(params: {
  origin: string;
  destination: string;
  departure_date: string;
  return_date?: string;
  passengers: { type: string }[];
  cabin_class?: string;
}) {
  const slices = [
    {
      origin: params.origin,
      destination: params.destination,
      departure_date: params.departure_date,
    },
  ];
  if (params.return_date) {
    slices.push({
      origin: params.destination,
      destination: params.origin,
      departure_date: params.return_date,
    });
  }

  // Create offer request
  const res = await duffelRequest("/air/offer_requests", "POST", {
    data: {
      slices,
      passengers: params.passengers,
      cabin_class: params.cabin_class || "economy",
    },
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.errors?.[0]?.message || "Failed to search flights");
  }

  const data = await res.json();
  const offers = data.data.offers || [];

  // Apply 6% markup to each offer
  const markedOffers = offers.map(
    (offer: {
      id: string;
      total_amount: string;
      total_currency: string;
      slices: unknown[];
      owner: { name: string; logo_symbol_url: string };
      passengers: unknown[];
    }) => {
      const { marked, markup } = applyMarkup(offer.total_amount);
      return {
        id: offer.id,
        original_amount: offer.total_amount,
        display_amount: marked,
        markup_amount: markup,
        currency: offer.total_currency,
        slices: offer.slices,
        airline: offer.owner?.name,
        airline_logo: offer.owner?.logo_symbol_url,
        passengers: offer.passengers,
      };
    }
  );

  return {
    offer_request_id: data.data.id,
    offers: markedOffers.slice(0, 20),
    total_offers: offers.length,
  };
}

// Create booking (order)
async function createBooking(params: {
  offer_id: string;
  passengers: {
    id: string;
    given_name: string;
    family_name: string;
    born_on: string;
    email: string;
    phone_number: string;
    gender: string;
    title: string;
  }[];
  payment_type?: string;
}) {
  const res = await duffelRequest("/air/orders", "POST", {
    data: {
      selected_offers: [params.offer_id],
      passengers: params.passengers,
      type: "instant",
      payments: [
        {
          type: params.payment_type || "balance",
          currency: "USD",
          amount: "0", // Duffel handles this
        },
      ],
    },
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.errors?.[0]?.message || "Failed to create booking");
  }

  const data = await res.json();
  const order = data.data;
  const { marked, markup } = applyMarkup(order.total_amount);

  return {
    order_id: order.id,
    booking_reference: order.booking_reference,
    original_amount: order.total_amount,
    customer_amount: marked,
    our_markup: markup,
    currency: order.total_currency,
    airline: order.owner?.name,
    passengers: order.passengers,
    slices: order.slices,
    status: order.status || "confirmed",
    created_at: order.created_at,
  };
}

// Cancel booking
async function cancelBooking(params: { order_id: string }) {
  // Get cancellation quote
  const quoteRes = await duffelRequest(
    "/air/order_cancellations",
    "POST",
    {
      data: { order_id: params.order_id },
    }
  );

  if (!quoteRes.ok) {
    const err = await quoteRes.json();
    throw new Error(
      err.errors?.[0]?.message || "Failed to get cancellation quote"
    );
  }

  const quoteData = await quoteRes.json();
  const cancellation = quoteData.data;

  // Apply 2% platform fee on operator penalty
  const operatorPenalty = cancellation.refund_amount
    ? (
        parseFloat(cancellation.refund_amount) -
        parseFloat(cancellation.refund_amount)
      ).toString()
    : "0";

  const { total: totalFee, platformFee } = applyPlatformFee(
    cancellation.penalty_amount || "0"
  );

  // Confirm cancellation
  const confirmRes = await duffelRequest(
    `/air/order_cancellations/${cancellation.id}/actions/confirm`,
    "POST"
  );

  if (!confirmRes.ok) {
    const err = await confirmRes.json();
    throw new Error(
      err.errors?.[0]?.message || "Failed to confirm cancellation"
    );
  }

  const confirmData = await confirmRes.json();

  return {
    cancellation_id: confirmData.data.id,
    refund_amount: cancellation.refund_amount,
    operator_penalty: cancellation.penalty_amount || "0",
    platform_fee: platformFee,
    total_customer_fee: totalFee,
    refund_currency: cancellation.refund_currency,
    status: confirmData.data.status || "confirmed",
  };
}

// Get order details
async function getOrder(params: { order_id: string }) {
  const res = await duffelRequest(
    `/air/orders/${params.order_id}`,
    "GET"
  );

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.errors?.[0]?.message || "Failed to get order");
  }

  const data = await res.json();
  const order = data.data;
  const { marked, markup } = applyMarkup(order.total_amount);

  return {
    order_id: order.id,
    booking_reference: order.booking_reference,
    original_amount: order.total_amount,
    customer_amount: marked,
    our_markup: markup,
    currency: order.total_currency,
    airline: order.owner?.name,
    airline_logo: order.owner?.logo_symbol_url,
    passengers: order.passengers,
    slices: order.slices,
    status: order.status,
    created_at: order.created_at,
  };
}

serveWithSentry("duffel-flights", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // ── Feature gate ─────────────────────────────────────────────────
    // This function was shipping with NO AUTH on a money-moving flight
    // booking endpoint, and the booking math hard-coded amount="0".
    // Until a real product owner re-validates the flow, it ships off.
    // To re-enable, set ENABLE_DUFFEL_FLIGHTS=true and complete the
    // auth/tenant/idempotency wiring below the gate.
    if (Deno.env.get("ENABLE_DUFFEL_FLIGHTS") !== "true") {
      return new Response(JSON.stringify({ error: "not_found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── Auth ─────────────────────────────────────────────────────────
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const url = new URL(req.url);
    const action = url.searchParams.get("action");

    if (req.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    let result: unknown;

    switch (action) {
      case "search":
        result = await searchFlights(body);
        break;
      case "book":
        result = await createBooking(body);
        break;
      case "cancel":
        result = await cancelBooking(body);
        break;
      case "get_order":
        result = await getOrder(body);
        break;
      default:
        return new Response(
          JSON.stringify({
            error: "Invalid action. Use: search, book, cancel, get_order",
          }),
          {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
    }

    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("duffel-flights error:", err);
    return new Response(
      JSON.stringify({ error: "internal_error" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
