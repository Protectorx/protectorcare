// The `billing` function: the platform-subscription endpoints, served as
// /functions/v1/billing/<route> (see _shared/router.ts). Formerly the stripe-portal,
// stripe-change-plan, billing-sync-seats, billing-resync, billing-invoices and billing-grace-sms
// functions; each route keeps its own CORS, OPTIONS and auth handling. verify_jwt = true for the
// whole group (config.toml) — grace-sms depends on it: public.run_billing_grace_notices posts to it
// via pg_net with the vault service_role JWT, and isServiceRoleAuth trusts the gateway-verified claims.
// purge-files (SEC6) relies on it the same way: public.run_tenant_purges posts to it.
// stripe-checkout stays a separate function (verify_jwt = false).
import { serveRoutes } from "../_shared/router.ts";
import { handler as portal } from "./portal.ts";
import { handler as changePlan } from "./change-plan.ts";
import { handler as syncSeats } from "./sync-seats.ts";
import { handler as resync } from "./resync.ts";
import { handler as invoices } from "./invoices.ts";
import { handler as graceSms } from "./grace-sms.ts";
import { handler as purgeFiles } from "./purge-files.ts";

serveRoutes("billing", {
  portal,
  "change-plan": changePlan,
  "sync-seats": syncSeats,
  resync,
  invoices,
  "grace-sms": graceSms,
  "purge-files": purgeFiles,
});
