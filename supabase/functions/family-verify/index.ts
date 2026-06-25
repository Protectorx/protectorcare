import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  try {
    const body = await req.json();
    const {
      // Common
      family_name,
      family_email,
      relationship,
      // NDIS / Aged Care path
      client_name,
      ndis_number,
      aged_care_number,
      date_of_birth,
      address,
      // Childcare path
      care_type,
      child_first_name,
      child_last_name,
      child_date_of_birth,
    } = body || {};

    const isChildcare = care_type === "childcare"
      || (!!child_first_name && !!child_date_of_birth && !ndis_number && !aged_care_number);

    // --- Common input validation ---
    if (!family_name || !family_email) {
      return new Response(
        JSON.stringify({ error: "Your name and email are required." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (isChildcare) {
      if (!child_first_name || !child_date_of_birth) {
        return new Response(
          JSON.stringify({ error: "Child first name and date of birth are required." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    } else {
      if (!client_name || !date_of_birth) {
        return new Response(
          JSON.stringify({ error: "Client name and date of birth are required." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (!ndis_number && !aged_care_number) {
        return new Response(
          JSON.stringify({ error: "Either NDIS number or Aged Care number is required." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

    // --- Rate limiting: max 5 attempts per IP per hour ---
    const oneHourAgo = new Date(Date.now() - 3600_000).toISOString();
    const { count: recentAttempts } = await supabase
      .from("family_verification_attempts")
      .select("*", { count: "exact", head: true })
      .eq("ip_address", ip)
      .gte("attempted_at", oneHourAgo);

    if ((recentAttempts ?? 0) >= 5) {
      return new Response(
        JSON.stringify({ error: "Too many verification attempts. Please try again later." }),
        { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // ─── Childcare verification path ─────────────────────────────────────
    if (isChildcare) {
      const childDob = new Date(child_date_of_birth).toISOString().split("T")[0];

      // Match enrolment by child first name + DOB + parent_email (case-insensitive).
      // Optional last name. The enrolment must have a guardian_id linked.
      let q = supabase
        .from("childcare_enrolments")
        .select("id, tenant_id, guardian_id, child_first_name, child_last_name, child_date_of_birth, parent_email, parent_name")
        .ilike("child_first_name", child_first_name.trim())
        .eq("child_date_of_birth", childDob)
        .ilike("parent_email", family_email.trim())
        .not("guardian_id", "is", null)
        .is("deleted_at", null);

      if (child_last_name) q = q.ilike("child_last_name", child_last_name.trim());

      const { data: enrolMatches, error: enrolErr } = await q;

      const matchedEnrol = (enrolMatches || [])[0];

      await supabase.from("family_verification_attempts").insert({
        ip_address: ip,
        client_name: `${child_first_name} ${child_last_name || ""}`.trim(),
        success: !!matchedEnrol,
      });

      if (enrolErr || !matchedEnrol) {
        return new Response(
          JSON.stringify({ error: "We couldn't match your child's enrolment. Please check the details with your centre." }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const guardianId = matchedEnrol.guardian_id as string;
      const tenantId = matchedEnrol.tenant_id as string;

      // Existing portal user for this guardian + email?
      const { data: existing } = await supabase
        .from("family_portal_users")
        .select("id, access_token, is_active")
        .eq("guardian_id", guardianId)
        .eq("email", family_email.trim().toLowerCase())
        .maybeSingle();

      if (existing?.is_active && existing.access_token) {
        return new Response(
          JSON.stringify({
            success: true,
            token: existing.access_token,
            client_name: `${matchedEnrol.child_first_name} ${matchedEnrol.child_last_name}`.trim(),
            message: "Access already granted. Use your existing portal link.",
          }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const token = crypto.randomUUID();
      if (existing && !existing.is_active) {
        await supabase
          .from("family_portal_users")
          .update({
            is_active: true,
            access_token: token,
            verified_at: new Date().toISOString(),
            verification_method: "self_service_childcare",
            name: family_name.trim(),
            relationship: relationship || null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id);
      } else {
        const { error: insErr } = await supabase.from("family_portal_users").insert({
          tenant_id: tenantId,
          guardian_id: guardianId,
          // client_id intentionally null — childcare flow uses guardian_id.
          name: family_name.trim(),
          email: family_email.trim().toLowerCase(),
          relationship: relationship || null,
          access_token: token,
          is_active: true,
          verified_at: new Date().toISOString(),
          verification_method: "self_service_childcare",
        });
        if (insErr) {
          console.error("Portal user insert (childcare) failed:", insErr);
          return new Response(
            JSON.stringify({ error: "Could not create portal access. Please contact your centre." }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
      }

      return new Response(
        JSON.stringify({
          success: true,
          token,
          client_name: `${matchedEnrol.child_first_name} ${matchedEnrol.child_last_name}`.trim(),
          message: "Verification successful! You can now access the Family Portal.",
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // --- Find matching client (NDIS / Aged Care) ---
    let query = supabase
      .from("clients")
      .select("id, name, ndis_number, aged_care_number, date_of_birth, address, tenant_id, segment")
      .ilike("name", client_name.trim())
      .eq("status", "active")
      .is("deleted_at", null);

    if (ndis_number) {
      query = query.eq("ndis_number", ndis_number.trim());
    }
    if (aged_care_number) {
      query = query.eq("aged_care_number", aged_care_number.trim());
    }

    const { data: clients, error: clientError } = await query;

    if (clientError) {
      console.error("Client lookup error:", clientError);
      return new Response(
        JSON.stringify({ error: "Verification failed. Please check your details." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Verify DOB match (and optionally address)
    const matched = clients?.find((c: any) => {
      // DOB must match
      if (!c.date_of_birth) return false;
      const inputDob = new Date(date_of_birth).toISOString().split("T")[0];
      const clientDob = new Date(c.date_of_birth).toISOString().split("T")[0];
      if (inputDob !== clientDob) return false;

      // If address provided, do a fuzzy check
      if (address && c.address) {
        const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!normalize(c.address).includes(normalize(address.substring(0, 20)))) return false;
      }

      return true;
    });

    // Log attempt
    await supabase.from("family_verification_attempts").insert({
      ip_address: ip,
      client_name: client_name.trim(),
      success: !!matched,
    });

    if (!matched) {
      return new Response(
        JSON.stringify({ error: "Verification failed. Please check your details and try again." }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // --- Check for existing active portal user with same email + client ---
    const { data: existing } = await supabase
      .from("family_portal_users")
      .select("id, access_token, is_active")
      .eq("client_id", matched.id)
      .eq("email", family_email.trim().toLowerCase())
      .maybeSingle();

    if (existing?.is_active && existing.access_token) {
      // Return existing token
      return new Response(
        JSON.stringify({
          success: true,
          token: existing.access_token,
          client_name: matched.name,
          message: "Access already granted. Use your existing portal link.",
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // --- Create new portal user with auto-generated token ---
    const token = crypto.randomUUID();

    if (existing && !existing.is_active) {
      // Reactivate
      await supabase
        .from("family_portal_users")
        .update({
          is_active: true,
          access_token: token,
          verified_at: new Date().toISOString(),
          verification_method: "self_service",
          name: family_name.trim(),
          relationship: relationship || null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existing.id);
    } else {
      await supabase.from("family_portal_users").insert({
        tenant_id: matched.tenant_id,
        client_id: matched.id,
        name: family_name.trim(),
        email: family_email.trim().toLowerCase(),
        relationship: relationship || null,
        access_token: token,
        is_active: true,
        verified_at: new Date().toISOString(),
        verification_method: "self_service",
      });
    }

    return new Response(
      JSON.stringify({
        success: true,
        token,
        client_name: matched.name,
        message: "Verification successful! You can now access the Family Portal.",
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    console.error("Family verification error:", msg);
    return new Response(
      JSON.stringify({ error: "An error occurred during verification." }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
