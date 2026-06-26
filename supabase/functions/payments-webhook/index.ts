import { createClient } from 'npm:@supabase/supabase-js@2';
import { verifyWebhook, EventName, type PaddleEnv } from '../_shared/paddle.ts';

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";

let _supabase: ReturnType<typeof createClient> | null = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );
  }
  return _supabase;
}

// Map a price external_id -> entitlement scope
function scopeFromPriceId(priceId: string): 'document' | 'bundle_core' | 'bundle_sda' | 'bundle_both' | null {
  if (priceId === 'compliance_bundle_both_price') return 'bundle_both';
  if (priceId === 'compliance_bundle_core_price') return 'bundle_core';
  if (priceId === 'compliance_bundle_sda_price') return 'bundle_sda';
  if (priceId === 'compliance_doc_single_price') return 'document';
  return null;
}

async function handleTransactionCompleted(data: any, env: PaddleEnv) {
  const txnId = data.id;
  const customerId = data.customerId;
  const customData = data.customData || {};
  const email: string | undefined = data.customer?.email || customData.email;
  if (!email) {
    console.warn('payments-webhook: no email on transaction', txnId);
    return;
  }

  const items = data.items || data.details?.lineItems || [];
  for (const item of items) {
    const priceId = item.price?.importMeta?.externalId || item.price?.import_meta?.external_id;
    if (!priceId) {
      console.warn('payments-webhook: missing externalId on item', { txnId });
      continue;
    }
    const scope = scopeFromPriceId(priceId);
    if (!scope) {
      console.log('payments-webhook: unknown price', priceId);
      continue;
    }

    if (scope === 'document') {
      // For per-doc purchase, expect customData.documentIds = [uuid,...]
      const docIds: string[] = customData.documentIds || [];
      const qty = item.quantity || 1;
      if (!docIds.length) {
        console.warn('payments-webhook: document scope without documentIds', txnId);
        continue;
      }
      const unitAmount = Number(item.totals?.subtotal || 6599) / 100;
      for (const docId of docIds.slice(0, qty)) {
        await getSupabase().from('compliance_doc_entitlements').upsert({
          email,
          scope: 'document',
          document_id: docId,
          user_id: customData.userId || null,
          tenant_id: customData.tenantId || null,
          paddle_transaction_id: txnId,
          paddle_customer_id: customerId,
          amount_paid: unitAmount,
          currency: data.currencyCode || 'AUD',
          environment: env,
          status: 'active',
          prefill: !!customData.prefill,
          invoice_email: customData.invoiceEmail || email,
        }, { onConflict: 'paddle_transaction_id,scope,document_id', ignoreDuplicates: true });
      }
    } else {
      const amount = Number(item.totals?.total || item.totals?.subtotal || 0) / 100;
      await getSupabase().from('compliance_doc_entitlements').upsert({
        email,
        scope,
        document_id: null,
        user_id: customData.userId || null,
        tenant_id: customData.tenantId || null,
        paddle_transaction_id: txnId,
        paddle_customer_id: customerId,
        amount_paid: amount,
        currency: data.currencyCode || 'AUD',
        environment: env,
        status: 'active',
        prefill: !!customData.prefill,
        invoice_email: customData.invoiceEmail || email,
      });
    }
  }

  try {
    const recipient = customData.invoiceEmail || email;
    const siteOrigin = Deno.env.get('PUBLIC_SITE_ORIGIN') || '';
    const accessUrl = `${siteOrigin}/compliance-docs/success?email=${encodeURIComponent(recipient)}`;
    await getSupabase().functions.invoke('send-transactional-email', {
      body: {
        templateName: 'compliance-purchase-receipt',
        recipientEmail: recipient,
        idempotencyKey: `compliance-receipt-${txnId}`,
        templateData: {
          accessUrl,
          invoiceUrl: (data as any).invoiceUrl || (data as any).invoice_url || null,
          prefill: !!customData.prefill,
          transactionId: txnId,
        },
      },
    });
  } catch (e) {
    console.warn('receipt email send failed', e);
  }
}

serveWithSentry("payments-webhook", async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const url = new URL(req.url);
  const env = (url.searchParams.get('env') || 'sandbox') as PaddleEnv;
  try {
    const event = await verifyWebhook(req, env);
    switch (event.eventType) {
      case EventName.TransactionCompleted:
        await handleTransactionCompleted(event.data, env);
        break;
      default:
        console.log('Unhandled event:', event.eventType);
    }
    return new Response(JSON.stringify({ received: true }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  } catch (e) {
    console.error('Webhook error:', e);
    return new Response('Webhook error', { status: 400 });
  }
});
