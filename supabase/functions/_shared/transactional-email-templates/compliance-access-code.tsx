import * as React from 'npm:react@18.3.1'
import { Body, Container, Head, Heading, Html, Preview, Section, Text } from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

const SITE_NAME = 'ProtectorCare'

interface Props {
  code?: string
  ttlMinutes?: number
}

const ComplianceAccessCodeEmail = ({ code, ttlMinutes = 10 }: Props) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Your {SITE_NAME} access code</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Your access code</Heading>
        <Text style={text}>
          Enter this code to access your {SITE_NAME} compliance documents. It expires in{' '}
          {ttlMinutes} minutes and can be used once.
        </Text>

        <Section style={{ textAlign: 'center', margin: '28px 0' }}>
          <Text style={codeStyle}>{code ?? '------'}</Text>
        </Section>

        <Text style={muted}>
          If you didn't request this, you can safely ignore this email — no one can access your
          documents without the code.
        </Text>

        <Text style={footer}>— The {SITE_NAME} team</Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: ComplianceAccessCodeEmail,
  subject: 'Your access code',
  displayName: 'Compliance access code',
  previewData: { code: '123456', ttlMinutes: 10 },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '24px 28px', maxWidth: '560px' }
const h1 = { fontSize: '22px', fontWeight: 'bold', color: '#201e1d', margin: '0 0 16px' }
const text = { fontSize: '14px', color: '#333', lineHeight: '1.5', margin: '0 0 16px' }
const muted = { fontSize: '13px', color: '#777', lineHeight: '1.5', margin: '20px 0 0' }
const footer = { fontSize: '12px', color: '#999', margin: '32px 0 0' }
const codeStyle = {
  fontSize: '34px', fontWeight: 'bold', letterSpacing: '8px', color: '#201e1d',
  fontFamily: 'monospace', margin: '0',
}
