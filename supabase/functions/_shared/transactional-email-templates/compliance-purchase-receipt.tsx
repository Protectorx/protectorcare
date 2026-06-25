import * as React from 'npm:react@18.3.1'
import { Body, Button, Container, Head, Heading, Html, Preview, Section, Text, Link } from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

const SITE_NAME = 'ProtectorCare'

interface Props {
  accessUrl?: string
  invoiceUrl?: string | null
  prefill?: boolean
  transactionId?: string
}

const ComplianceReceiptEmail = ({ accessUrl, invoiceUrl, prefill, transactionId }: Props) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Your {SITE_NAME} compliance documents are ready to download</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Thanks for your purchase</Heading>
        <Text style={text}>
          Your {SITE_NAME} compliance documents are ready. {prefill
            ? 'They have been personalised with your business details and logo.'
            : 'You ordered the standard template versions — open the link below to download.'}
        </Text>

        <Section style={{ textAlign: 'center', margin: '28px 0' }}>
          {accessUrl ? (
            <Button href={accessUrl} style={btn}>Open my document library</Button>
          ) : null}
        </Section>

        {invoiceUrl ? (
          <Text style={text}>
            Need the invoice for your records?{' '}
            <Link href={invoiceUrl} style={link}>Download your invoice</Link>.
          </Text>
        ) : null}

        {!prefill ? (
          <Text style={muted}>
            Want these documents pre-filled with your business name, ABN, address and logo? You can
            opt in next time at checkout.
          </Text>
        ) : null}

        <Text style={footer}>
          Reference: {transactionId ?? '—'}<br />
          — The {SITE_NAME} team
        </Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: ComplianceReceiptEmail,
  subject: 'Your compliance documents are ready',
  displayName: 'Compliance purchase receipt',
  previewData: {
    accessUrl: 'https://example.com/compliance-docs/success?email=jane@acme.com',
    invoiceUrl: 'https://paddle.com/invoice/123',
    prefill: true,
    transactionId: 'txn_123',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '24px 28px', maxWidth: '560px' }
const h1 = { fontSize: '22px', fontWeight: 'bold', color: '#0a1d4a', margin: '0 0 16px' }
const text = { fontSize: '14px', color: '#333', lineHeight: '1.5', margin: '0 0 16px' }
const muted = { fontSize: '13px', color: '#777', lineHeight: '1.5', margin: '20px 0 0' }
const footer = { fontSize: '12px', color: '#999', margin: '32px 0 0' }
const link = { color: '#0a1d4a', textDecoration: 'underline' }
const btn = {
  backgroundColor: '#0a1d4a', color: '#ffffff', padding: '12px 22px',
  borderRadius: '6px', textDecoration: 'none', fontSize: '14px', fontWeight: 'bold',
}
