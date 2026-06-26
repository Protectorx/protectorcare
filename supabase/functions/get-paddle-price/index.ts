import { gatewayFetch, type PaddleEnv } from '../_shared/paddle.ts';

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function resolve(priceId: string, env: PaddleEnv): Promise<string> {
  const res = await gatewayFetch(env, `/prices?external_id=${encodeURIComponent(priceId)}`);
  const data = await res.json();
  if (!data.data?.length) throw new Error(`Price not found: ${priceId}`);
  return data.data[0].id;
}

serveWithSentry("get-paddle-price", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const { priceId, environment } = await req.json();
    const env: PaddleEnv = environment === 'live' ? 'live' : 'sandbox';
    const paddleId = await resolve(priceId, env);
    return new Response(JSON.stringify({ paddleId }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
