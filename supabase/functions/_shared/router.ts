// Path router for grouped edge functions.
//
// The project is at Supabase's 100-edge-function cap, so related endpoints are deployed as routes
// of one function and called at /functions/v1/<group>/<route> (supabase-js:
// supabase.functions.invoke("<group>/<route>", opts)). Each route module exports a handler with the
// same body its old standalone function had; this file only dispatches to it.
//
// Every route of a group shares the function's verify_jwt setting and cold start: a route module
// must not do anything at import time that can throw (env reads with `!`, client construction,
// top-level await), or it takes down every route in the group.

import { routeOf } from "./route-path.ts";
import { withRequestSentry } from "./sentry-edge.ts";

export type RouteHandler = (req: Request) => Promise<Response>;

const NOT_FOUND_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};

/**
 * Serves `routes` under `/<group>/<route>`. Each route is Sentry-instrumented as
 * "<group>/<route>" (tagged `route`), exactly as serveWithSentry does for a standalone function;
 * OPTIONS, CORS and auth remain each route handler's own business. Unknown routes get a 404 JSON
 * body listing the available ones.
 */
export function serveRoutes(group: string, routes: Record<string, RouteHandler>): void {
  // Wrap once per cold start, not per request.
  const wrapped: Record<string, RouteHandler> = Object.fromEntries(
    Object.entries(routes).map(([route, handler]) => [
      route,
      withRequestSentry(`${group}/${route}`, handler, { route }),
    ]),
  );
  const available = Object.keys(routes);

  Deno.serve(async (req) => {
    const route = routeOf(req.url, group);
    // Own keys only, so "constructor" / "__proto__" can never resolve to a prototype member.
    const h = route !== null && Object.hasOwn(routes, route) ? wrapped[route] : undefined;
    if (!h) {
      return new Response(
        JSON.stringify({ error: "unknown_route", route, available }),
        { status: 404, headers: NOT_FOUND_HEADERS },
      );
    }
    return await h(req);
  });
}
