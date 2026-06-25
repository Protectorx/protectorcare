import * as React from 'npm:react@18.3.1'
import {
  Body, Container, Head, Heading, Html, Preview, Text, Section, Hr, Button,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

const DEFAULT_SITE_NAME = "Unified Business Hub"

interface InvoiceNotificationProps {
  clientName?: string
  invoiceNumber?: string
  total?: number | string
  dueDate?: string
  companyName?: string
  companyPhone?: string
  companyEmail?: string
  currencySymbol?: string
}

const InvoiceNotificationEmail = ({
  clientName,
  invoiceNumber,
  total,
  dueDate,
  companyName,
  companyPhone,
  companyEmail,
  currencySymbol = '$',
}: InvoiceNotificationProps) => {
  const siteName = companyName || DEFAULT_SITE_NAME
  return (
    <Html lang="en" dir="ltr">
      <Head />
      <Preview>Invoice {invoiceNumber || ''} from {siteName}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Section style={headerSection}>
            <Heading style={h1}>Invoice Ready</Heading>
          </Section>

          <Text style={text}>
            Hi {clientName || 'there'},
          </Text>

          <Text style={text}>
            A new invoice has been issued for your account. Please find the details below:
          </Text>

          <Section style={detailsBox}>
            <Text style={detailRow}>
              <strong>Invoice Number:</strong> {invoiceNumber || '—'}
            </Text>
            <Text style={detailRow}>
              <strong>Amount Due:</strong> {currencySymbol}{typeof total === 'number' ? total.toFixed(2) : total || '0.00'}
            </Text>
            <Text style={detailRow}>
              <strong>Due Date:</strong> {dueDate || 'On receipt'}
            </Text>
          </Section>

          <Text style={text}>
            If you have any questions regarding this invoice, please don't hesitate to contact us
            {companyEmail ? ` at ${companyEmail}` : ''}
            {companyPhone ? ` or call ${companyPhone}` : ''}.
          </Text>

          <Text style={footer}>
            Thank you for your business.
          </Text>
          <Text style={footerLight}>
            — The {siteName} Team
          </Text>
        </Container>
      </Body>
    </Html>
  )
}

export const template = {
  component: InvoiceNotificationEmail,
  subject: (data: Record<string, any>) =>
    `Invoice ${data.invoiceNumber || ''} from ${data.companyName || DEFAULT_SITE_NAME}`,
  displayName: 'Invoice notification',
  previewData: {
    clientName: 'Jane Smith',
    invoiceNumber: 'INV-0042',
    total: 1250.00,
    dueDate: '15 Jan 2026',
    companyName: 'Acme Services',
    companyEmail: 'billing@acme.com',
    companyPhone: '0400 000 000',
    currencySymbol: '$',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: "'IBM Plex Sans', Arial, sans-serif" }
const container = { padding: '32px 28px', maxWidth: '560px', margin: '0 auto' }
const headerSection = {
  borderBottom: '3px solid #1a8a7a',
  paddingBottom: '16px',
  marginBottom: '24px',
}
const h1 = {
  fontSize: '24px',
  fontWeight: '600' as const,
  color: '#1a1a2e',
  margin: '0',
}
const text = {
  fontSize: '15px',
  color: '#374151',
  lineHeight: '1.6',
  margin: '0 0 16px',
}
const detailsBox = {
  backgroundColor: '#f8fafb',
  border: '1px solid #e5e7eb',
  borderRadius: '8px',
  padding: '20px 24px',
  margin: '20px 0 24px',
}
const detailRow = {
  fontSize: '15px',
  color: '#1a1a2e',
  lineHeight: '1.8',
  margin: '0',
}
const footer = {
  fontSize: '14px',
  color: '#64748b',
  margin: '24px 0 4px',
}
const footerLight = {
  fontSize: '13px',
  color: '#94a3b8',
  margin: '0',
}
