import * as React from 'npm:react@18.3.1'
import {
  Body, Button, Container, Head, Heading, Hr, Html, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

const SITE_NAME = 'ProtectorCare'

interface WorkerMobileInviteProps {
  employee_first_name?: string
  employee_name?: string
  tenant_name?: string
  setup_url?: string
}

const WorkerMobileInviteEmail = ({
  employee_first_name,
  tenant_name,
  setup_url,
}: WorkerMobileInviteProps) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Set up your {SITE_NAME} mobile access</Preview>
    <Body style={main}>
      <Container style={container}>
        <Section style={header}>
          <Heading style={h1}>{SITE_NAME}</Heading>
        </Section>

        <Heading style={h2}>
          {employee_first_name ? `Hi ${employee_first_name},` : 'Hi,'}
        </Heading>

        <Text style={text}>
          Your manager{tenant_name ? ` at ${tenant_name}` : ''} has set up mobile access for you on {SITE_NAME} —
          the platform we use to manage shifts, clock in/out, and write progress notes.
        </Text>

        <Text style={text}>
          Tap the button below on your phone to set up your 4-digit PIN:
        </Text>

        <Section style={buttonSection}>
          <Button style={button} href={setup_url || 'https://protectorcare.com.au/m/setup'}>
            Set up mobile access
          </Button>
        </Section>

        <Text style={smallText}>
          This link will expire in 7 days. If you don't recognise this email, you can ignore it safely.
        </Text>

        <Hr style={hr} />

        <Text style={footer}>
          — The {SITE_NAME} team
        </Text>
        <Text style={footer}>
          hello@protectorcare.com.au
        </Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: WorkerMobileInviteEmail,
  subject: (data: Record<string, any>) =>
    `Set up your ProtectorCare mobile access${data?.employee_name ? ` — ${data.employee_name}` : ''}`,
  displayName: 'Worker mobile invite',
  previewData: {
    employee_first_name: 'Jamie',
    employee_name: 'Jamie Smith',
    tenant_name: 'Sunrise Care',
    setup_url: 'https://protectorcare.com.au/m/setup/example-token',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '20px 25px', maxWidth: '560px' }
const header = { padding: '12px 0 24px' }
const h1 = { fontSize: '20px', fontWeight: 'bold', color: '#0f172a', margin: 0 }
const h2 = { fontSize: '22px', fontWeight: 'bold', color: '#0f172a', margin: '0 0 16px' }
const text = { fontSize: '15px', color: '#334155', lineHeight: '1.6', margin: '0 0 16px' }
const smallText = { fontSize: '13px', color: '#64748b', lineHeight: '1.5', margin: '16px 0 0' }
const buttonSection = { textAlign: 'center' as const, margin: '28px 0' }
const button = {
  backgroundColor: '#0f766e',
  color: '#ffffff',
  padding: '14px 28px',
  borderRadius: '8px',
  fontSize: '15px',
  fontWeight: 'bold',
  textDecoration: 'none',
  display: 'inline-block',
}
const hr = { borderColor: '#e2e8f0', margin: '32px 0 16px' }
const footer = { fontSize: '12px', color: '#94a3b8', margin: '4px 0' }
