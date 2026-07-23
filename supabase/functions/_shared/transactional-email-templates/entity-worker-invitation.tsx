import * as React from 'npm:react@18.3.1'
import {
  Body, Button, Container, Head, Heading, Hr, Html, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

const SITE_NAME = 'ProtectorCare'

interface EntityWorkerInvitationProps {
  business_name?: string
  role_label?: string
  accept_url?: string
}

const EntityWorkerInvitationEmail = ({
  business_name,
  role_label,
  accept_url,
}: EntityWorkerInvitationProps) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>You've been invited to join {business_name || 'a business'} on {SITE_NAME}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Section style={header}>
          <Heading style={h1}>{SITE_NAME}</Heading>
        </Section>

        <Heading style={h2}>You've been invited to join a team</Heading>

        <Text style={text}>
          <strong>{business_name || 'A business'}</strong> has invited you to join their team on {SITE_NAME}
          {role_label ? ` as a ${role_label}` : ''}.
        </Text>

        <Text style={text}>
          Nothing changes on your account until you accept. Sign in with this email address and choose whether
          to accept or decline:
        </Text>

        <Section style={buttonSection}>
          <Button style={button} href={accept_url || 'https://prtcas.com.au/'}>
            Review invitation
          </Button>
        </Section>

        <Text style={smallText}>
          This invitation expires in 14 days. If you weren't expecting it, you can ignore this email or decline it
          — no access is granted unless you accept.
        </Text>

        <Hr style={hr} />

        <Text style={footer}>— The {SITE_NAME} team</Text>
        <Text style={footer}>hello@prtcas.com.au</Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: EntityWorkerInvitationEmail,
  subject: (data: Record<string, any>) =>
    `You've been invited to join ${data?.business_name || 'a team'} on ProtectorCare`,
  displayName: 'Worker team invitation',
  previewData: {
    business_name: 'Sunrise Support Co',
    role_label: 'support worker',
    accept_url: 'https://prtcas.com.au/accept-invite/example-id',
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
