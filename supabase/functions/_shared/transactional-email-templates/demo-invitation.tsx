import * as React from 'npm:react@18.3.1'
import {
  Body, Container, Head, Heading, Html, Preview, Text, Button, Hr, Section,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'
import { appLink } from '../app-url.ts'

const SITE_NAME = "Protector Care"

// Sent to an anonymous demo requester, so it carries NO caller-supplied text: interpolating the
// submitted name/company let anyone put arbitrary words (and links) into branded mail.
const DemoInvitationEmail = () => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Your ProtectorCare demo is ready — log in and explore</Preview>
    <Body style={main}>
      <Container style={container}>
        <Section style={header}>
          <Heading style={h1}>{SITE_NAME}</Heading>
        </Section>

        <Heading style={h2}>
          Welcome!
        </Heading>

        <Text style={text}>
          Thanks for requesting a demo. Your demo account is ready — explore how {SITE_NAME} automates NDIS billing, compliance, and daily operations.
        </Text>

        <Section style={buttonSection}>
          {/* The app's sign-up page (the APP_URL secret; never the marketing site: board task CFG2). */}
          <Button style={button} href={appLink('/signup?demo=1')}>
            Start Your Demo (pre-filled with sample data)
          </Button>
        </Section>

        <Text style={text}>
          Your demo includes access to all core modules: client management, shift rostering, NDIS claims, compliance tracking, and more.
        </Text>

        <Hr style={hr} />

        <Text style={footer}>
          Questions? Reply to this email — our team is here to help.
        </Text>
        <Text style={footer}>
          The {SITE_NAME} Team
        </Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: DemoInvitationEmail,
  subject: 'Your ProtectorCare demo is ready',
  displayName: 'Demo invitation',
  previewData: {},
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: "'Archivo', Arial, sans-serif" }
const container = { padding: '20px 25px', maxWidth: '560px', margin: '0 auto' }
const header = { textAlign: 'center' as const, marginBottom: '24px' }
const h1 = { fontSize: '24px', fontWeight: '700', color: '#ec3013', margin: '0' }
const h2 = { fontSize: '20px', fontWeight: '600', color: 'hsl(220, 25%, 10%)', margin: '0 0 16px' }
const text = { fontSize: '15px', color: 'hsl(220, 10%, 46%)', lineHeight: '1.6', margin: '0 0 20px' }
const buttonSection = { textAlign: 'center' as const, margin: '28px 0' }
const button = {
  backgroundColor: '#ec3013',
  color: '#ffffff',
  fontSize: '15px',
  fontWeight: '600',
  padding: '12px 32px',
  borderRadius: '0',
  textDecoration: 'none',
  display: 'inline-block',
}
const hr = { borderColor: '#e5e7eb', margin: '24px 0' }
const footer = { fontSize: '13px', color: '#999999', margin: '0 0 4px' }
