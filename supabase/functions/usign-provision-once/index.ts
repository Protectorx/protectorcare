// Retired (2026-12-25). usign-provision-once provisioned the U-Sign platform signing authority once, server-side,
// before any platform admin login existed. That is done: the signing key is in Vault, and provisioning or rotating
// it goes through usign/provision-key, which needs a signed-in platform admin. This stub is what is deployed. It
// answers 410 Gone to every request, does nothing else and reads no secret. The code that ran is kept outside the
// repository (backups/usign-provision-once-live-2026-12-25).
const headers = { "Content-Type": "application/json" };

Deno.serve(() =>
  new Response(
    JSON.stringify({ error: "gone", detail: "usign-provision-once is retired. Use usign/provision-key." }),
    { status: 410, headers },
  ));
