// The `usign` function: the staff / operator / internal U-Sign endpoints, served as
// /functions/v1/usign/<route> (see _shared/router.ts). Formerly the usign-provision-key, usign-send,
// usign-seal and usign-verify functions; each route keeps its own CORS, OPTIONS and auth handling.
// verify_jwt = true for the whole group (config.toml) — seal depends on it: usign-public/sign calls
// it with the vault service_role JWT (invokeInternalFunction), and isServiceRoleAuth trusts the
// gateway-verified claims. The external-signer routes are the separate `usign-public` function
// (verify_jwt = false).
import { serveRoutes } from "../_shared/router.ts";
import { handler as provisionKey } from "./provision-key.ts";
import { handler as send } from "./send.ts";
import { handler as seal } from "./seal.ts";
import { handler as verify } from "./verify.ts";

serveRoutes("usign", {
  "provision-key": provisionKey,
  send,
  seal,
  verify,
});
