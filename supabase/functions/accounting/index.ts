// The `accounting` function: connect / sync / disconnect for every accounting provider, served as
// /functions/v1/accounting/<route> (see _shared/router.ts). Formerly the accounting-connect,
// accounting-sync and accounting-disconnect functions; each route keeps its own CORS, OPTIONS and
// staff-auth handling. verify_jwt = true for the whole group (config.toml).
// accounting-callback stays a separate function: it is browser-invoked with no JWT
// (verify_jwt = false) and its URL is registered with Xero / QuickBooks / MYOB.
import { serveRoutes } from "../_shared/router.ts";
import { handler as connect } from "./connect.ts";
import { handler as sync } from "./sync.ts";
import { handler as disconnect } from "./disconnect.ts";

serveRoutes("accounting", { connect, sync, disconnect });
