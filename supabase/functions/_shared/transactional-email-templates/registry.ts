/// <reference types="npm:@types/react@18.3.1" />
import * as React from 'npm:react@18.3.1'

export interface TemplateEntry {
  component: React.ComponentType<any>
  subject: string | ((data: Record<string, any>) => string)
  to?: string
  displayName?: string
  previewData?: Record<string, any>
}

import { template as invoiceNotification } from './invoice-notification.tsx'
import { template as demoInvitation } from './demo-invitation.tsx'
import { template as compliancePurchaseReceipt } from './compliance-purchase-receipt.tsx'
import { template as complianceAccessCode } from './compliance-access-code.tsx'
import { template as workerMobileInvite } from './worker-mobile-invite.tsx'
import { template as entityWorkerInvitation } from './entity-worker-invitation.tsx'
import { template as trialEnding } from './trial-ending.tsx'
import { template as staffMessage } from './staff-message.tsx'

export const TEMPLATES: Record<string, TemplateEntry> = {
  'invoice-notification': invoiceNotification,
  'demo-invitation': demoInvitation,
  'compliance-purchase-receipt': compliancePurchaseReceipt,
  'compliance-access-code': complianceAccessCode,
  'worker-mobile-invite': workerMobileInvite,
  'entity-worker-invitation': entityWorkerInvitation,
  'trial-ending': trialEnding,
  'staff-message': staffMessage,
}
