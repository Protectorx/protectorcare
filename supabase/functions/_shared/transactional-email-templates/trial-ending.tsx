import * as React from 'npm:react@18.3.1'
import { Body, Button, Container, Head, Heading, Html, Preview, Section, Text } from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

const SITE_NAME = 'ProtectorCare'

interface Props {
  trialEndsAt?: string
  hasPaymentMethod?: boolean
  billingUrl?: string
}

function formatDate(iso?: string): string {
  if (!iso) return 'soon'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'soon'
  return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' })
}

// Sent by payments-webhook on customer.subscription.trial_will_end (3 days before the trial ends).
const TrialEndingEmail = ({ trialEndsAt, hasPaymentMethod, billingUrl }: Props) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Your {SITE_NAME} free trial ends on {formatDate(trialEndsAt)}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Your free trial ends on {formatDate(trialEndsAt)}</Heading>
        {hasPaymentMethod ? (
          <Text style={text}>
            Your subscription starts automatically on {formatDate(trialEndsAt)}: the card on file will be charged
            for your first billing period then, and on the same date each period after. Nothing to do if that's what you want.
          </Text>
        ) : (
          <Text style={text}>
            There's no payment method on file. When the trial ends your workspace will be locked until you activate
            your subscription — nothing is deleted, and everything picks up where you left off once payment succeeds.
          </Text>
        )}
        <Section style={{ textAlign: 'center', margin: '28px 0' }}>
          {billingUrl ? (
            <Button href={billingUrl} style={btn}>{hasPaymentMethod ? 'Review your subscription' : 'Add a payment method'}</Button>
          ) : null}
        </Section>
        <Text style={footer}>— The {SITE_NAME} team</Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: TrialEndingEmail,
  subject: (data: Record<string, any>) => `Your ${SITE_NAME} free trial ends on ${formatDate(data?.trialEndsAt)}`,
  displayName: 'Trial ending reminder',
  previewData: {
    trialEndsAt: '2026-10-29T00:00:00.000Z',
    hasPaymentMethod: true,
    billingUrl: 'https://app.example.com/settings/subscription',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '24px 28px', maxWidth: '560px' }
const h1 = { fontSize: '22px', fontWeight: 'bold', color: '#201e1d', margin: '0 0 16px' }
const text = { fontSize: '14px', color: '#333', lineHeight: '1.5', margin: '0 0 16px' }
const footer = { fontSize: '12px', color: '#999', margin: '32px 0 0' }
const btn = {
  backgroundColor: '#ec3013', color: '#ffffff', padding: '12px 22px',
  borderRadius: '0', textDecoration: 'none', fontSize: '14px', fontWeight: 'bold',
}
