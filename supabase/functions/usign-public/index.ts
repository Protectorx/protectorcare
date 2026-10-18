// The `usign-public` function: the external-signer U-Sign endpoints, served as
// /functions/v1/usign-public/<route> (see _shared/router.ts). Formerly the usign-session,
// usign-sign and usign-decline functions; each route keeps its own CORS, OPTIONS and auth handling.
// verify_jwt = false for the whole group (config.toml): signers have no account, so every route
// authenticates the signer itself by link token (+ access code) via _shared/usign-auth.ts. No route
// here may trust decoded JWT claims (isServiceRoleAuth). The staff / internal routes are the
// separate `usign` function (verify_jwt = true).
import { serveRoutes } from "../_shared/router.ts";
import { handler as session } from "./session.ts";
import { handler as sign } from "./sign.ts";
import { handler as decline } from "./decline.ts";

serveRoutes("usign-public", { session, sign, decline });
