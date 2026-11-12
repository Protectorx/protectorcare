// Types for manifest.mjs (imported by src/test/help-screens.test.ts).
export interface CapturePersona { env: string; label: string }
export interface CaptureStep { role: "tab" | "button"; name: string }
export interface CaptureScreen {
  id: string;
  persona: string;
  route: string;
  title?: string;
  /** /entity section id; the title comes from src/lib/entity-sections.ts. */
  section?: string;
  open?: CaptureStep[];
}
export const PERSONAS: Record<string, CapturePersona>;
export const SCREENS: CaptureScreen[];
export const READ_RPCS: ReadonlySet<string>;
export type RequestVerdict = "allow" | "block" | "block-unknown-rpc";
export function classifyRequest(method: string, urlString: string, apiHost: string): RequestVerdict;
