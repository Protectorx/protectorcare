import * as React from 'npm:react@18.3.1'
import {
  Body, Container, Head, Heading, Html, Preview, Text, Section,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

// A plain message typed by tenant staff in the Send Email dialog (Communications / record timelines).
// Staff-only (send-transactional-email refuses anon and non-staff callers). The organisation name is
// set by the server from the caller's tenant — never taken from the request — so staff cannot send
// as another provider. React escapes the body; line breaks are kept.

interface StaffMessageProps {
  subject?: string
  body?: string
  organisation?: string
}

const MAX_BODY = 10_000

const StaffMessageEmail = ({ subject, body, organisation }: StaffMessageProps) => {
  const org = organisation || 'ProtectorCare'
  const lines = String(body ?? '').slice(0, MAX_BODY).split(/\r?\n/)
  return (
    <Html lang="en" dir="ltr">
      <Head />
      <Preview>{subject || `A message from ${org}`}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Section style={headerSection}>
            <Heading style={h1}>{org}</Heading>
          </Section>
          {lines.map((line, i) => (
            <Text key={i} style={line.trim() ? text : spacer}>{line || ' '}</Text>
          ))}
          <Text style={footerLight}>
            Sent by {org} through ProtectorCare. Reply to {org} directly if you have questions.
          </Text>
        </Container>
      </Body>
    </Html>
  )
}

export const template = {
  component: StaffMessageEmail,
  subject: (data: Record<string, any>) => {
    const s = String(data.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200)
    return s || `A message from ${data.organisation || 'ProtectorCare'}`
  },
  displayName: 'Staff message (plain text)',
  previewData: {
    subject: 'Your support schedule next week',
    body: 'Hi Jane,\n\nYour Tuesday visit moves to 10am next week.\n\nThanks',
    organisation: 'Acme Care',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: "'Archivo', Arial, sans-serif" }
const container = { padding: '32px 28px', maxWidth: '560px', margin: '0 auto' }
const headerSection = { borderBottom: '3px solid #ec3013', paddingBottom: '16px', marginBottom: '24px' }
const h1 = { fontSize: '22px', fontWeight: '600' as const, color: '#1a1a2e', margin: '0' }
const text = { fontSize: '15px', color: '#374151', lineHeight: '1.6', margin: '0 0 4px' }
const spacer = { fontSize: '15px', lineHeight: '1.6', margin: '0 0 4px' }
const footerLight = { fontSize: '12px', color: '#94a3b8', margin: '28px 0 0' }
