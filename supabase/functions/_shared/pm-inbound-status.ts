// Plan-manager email intake: what the PRTCAS admin card's setup checklist can verify from inside the
// edge function — which secrets are set (never their values) and whether the domain's MX points at
// SES inbound. The SES receipt rule itself is not visible from here (no SES read permission), so the
// card lists it as a manual check.

export const PM_INBOUND_SECRETS = [
  { name: "PM_INBOUND_SNS_TOPIC_ARN", required: true, purpose: "SNS topic the SES receipt rule publishes to" },
  { name: "PM_INBOUND_S3_BUCKET", required: true, purpose: "S3 bucket the receipt rule stores messages in" },
  { name: "SES_AWS_ACCESS_KEY_ID", required: true, purpose: "AWS key that can read that bucket" },
  { name: "SES_AWS_SECRET_ACCESS_KEY", required: true, purpose: "AWS secret for that key" },
  { name: "PM_INBOUND_S3_REGION", required: false, purpose: "Bucket region (defaults to SES_AWS_REGION, then ap-southeast-2)" },
] as const;

export const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export interface InboundStatus {
  secrets: { name: string; required: boolean; purpose: string; set: boolean }[];
  secrets_ok: boolean;
  region: string;
  mx: { domain: string; checked: boolean; records: string[]; points_to_ses: boolean | null; error: string | null } | null;
}

/** An MX host that receives for Amazon SES in some region (inbound-smtp.<region>.amazonaws.com). */
export function isSesInboundMx(host: string): boolean {
  return /^inbound-smtp\.[a-z0-9-]+\.amazonaws\.com\.?$/i.test(host.trim());
}

export function inboundStatus(
  env: (k: string) => string | undefined,
  domain: string | null,
  mx: { records: string[] } | { error: string } | null,
): InboundStatus {
  const secrets = PM_INBOUND_SECRETS.map((s) => ({ ...s, set: !!(env(s.name) ?? "").trim() }));
  const region = env("PM_INBOUND_S3_REGION") || env("SES_AWS_REGION") || "ap-southeast-2";
  let mxOut: InboundStatus["mx"] = null;
  if (domain) {
    if (!mx) mxOut = { domain, checked: false, records: [], points_to_ses: null, error: null };
    else if ("error" in mx) mxOut = { domain, checked: false, records: [], points_to_ses: null, error: mx.error };
    else mxOut = { domain, checked: true, records: mx.records, points_to_ses: mx.records.some(isSesInboundMx), error: null };
  }
  return { secrets, secrets_ok: secrets.every((s) => !s.required || s.set), region, mx: mxOut };
}
