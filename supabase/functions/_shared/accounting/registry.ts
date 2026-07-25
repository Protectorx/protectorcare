import { AccountingAdapter } from "./core.ts";
import { xeroAdapter } from "./xero.ts";
import { quickbooksAdapter } from "./quickbooks.ts";
import { myobAdapter } from "./myob.ts";

const ALL: Record<string, AccountingAdapter> = {
  xero: xeroAdapter,
  quickbooks: quickbooksAdapter,
  myob: myobAdapter,
};

export function getAdapter(provider: string | undefined | null): AccountingAdapter | null {
  return (provider && ALL[provider]) || null;
}
export const PROVIDERS = Object.keys(ALL);
