import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: corsHeaders });

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function cleanText(value: unknown, max = 180): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function validateDestination(method: string, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("destination_details_required");
  }
  const d = input as Record<string, unknown>;

  if (method === "paypal") {
    const email = cleanText(d.email, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("valid_paypal_email_required");
    return { email };
  }

  if (method === "bank") {
    const bank_name = cleanText(d.bank_name);
    const account_holder = cleanText(d.account_holder);
    const account_number = cleanText(d.account_number, 80);
    const routing_number = cleanText(d.routing_number, 80);
    if (!bank_name || !account_holder || !account_number) throw new Error("bank_details_incomplete");
    return { bank_name, account_holder, account_number, ...(routing_number ? { routing_number } : {}) };
  }

  if (method === "mobile_wallet") {
    const provider = cleanText(d.provider);
    const phone = cleanText(d.phone, 50);
    const account_name = cleanText(d.account_name);
    if (!provider || !phone) throw new Error("mobile_wallet_details_incomplete");
    return { provider, phone, ...(account_name ? { account_name } : {}) };
  }

  throw new Error("unsupported_payout_method");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return respond({ error: "method_not_allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return respond({ error: "authentication_required" }, 401);

    const userClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser(token);
    const user = userData?.user;
    if (userError || !user) return respond({ error: "invalid_session" }, 401);

    const body = await req.json();
    const action = cleanText(body?.action, 40);

    if (action === "request") {
      const amount = Number(body.amount_credits);
      if (!Number.isSafeInteger(amount) || amount <= 0) return respond({ error: "invalid_amount" }, 400);
      const method = cleanText(body.payout_method, 30);
      const destination = validateDestination(method, body.destination_details);
      const idempotencyKey = cleanText(body.idempotency_key, 128);
      if (idempotencyKey.length < 12) return respond({ error: "valid_idempotency_key_required" }, 400);

      const { data, error } = await admin.rpc("request_creator_payout", {
        p_creator_id: user.id,
        p_amount_credits: amount,
        p_payout_method: method,
        p_idempotency_key: idempotencyKey,
        p_destination_details: destination,
      });
      if (error) return respond({ error: "payout_request_failed", detail: error.message }, 400);
      return respond({ success: true, request_id: data });
    }

    if (action === "list_mine") {
      const { data, error } = await admin.from("payout_requests")
        .select("id,amount_credits,amount_usd,payout_method,status,created_at,updated_at,admin_note,payment_reference,processed_at")
        .eq("creator_id", user.id)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) return respond({ error: "payout_history_unavailable" }, 500);
      return respond({ success: true, requests: data ?? [] });
    }

    if (action === "admin_list" || action === "admin_process") {
      const { data: adminRow, error: adminError } = await admin.from("payout_admins")
        .select("user_id").eq("user_id", user.id).maybeSingle();
      if (adminError || !adminRow) return respond({ error: "admin_access_required" }, 403);

      if (action === "admin_list") {
        const { data: requests, error } = await admin.from("payout_requests")
          .select("id,creator_id,amount_credits,amount_usd,payout_method,status,created_at,updated_at,admin_note,payment_reference,processed_at")
          .in("status", ["pending", "approved"])
          .order("created_at", { ascending: true })
          .limit(100);
        if (error) return respond({ error: "admin_payout_list_unavailable" }, 500);

        const ids = (requests ?? []).map((r) => r.id);
        const { data: destinations, error: destinationError } = ids.length
          ? await admin.from("payout_destinations")
              .select("payout_request_id,creator_id,destination_details,created_at")
              .in("payout_request_id", ids)
          : { data: [], error: null };
        if (destinationError) return respond({ error: "payout_destinations_unavailable" }, 500);
        return respond({ success: true, requests: requests ?? [], destinations: destinations ?? [] });
      }

      const requestId = cleanText(body.request_id, 80);
      const decision = cleanText(body.decision, 30);
      if (!/^[0-9a-f-]{36}$/i.test(requestId)) return respond({ error: "invalid_request_id" }, 400);
      if (!["approve", "reject", "mark_paid"].includes(decision)) return respond({ error: "invalid_decision" }, 400);
      const note = cleanText(body.admin_note, 500) || null;
      const paymentReference = cleanText(body.payment_reference, 180) || null;
      const { data, error } = await admin.rpc("process_creator_payout", {
        p_request_id: requestId,
        p_admin_id: user.id,
        p_action: decision,
        p_admin_note: note,
        p_payment_reference: paymentReference,
      });
      if (error) return respond({ error: "payout_processing_failed", detail: error.message }, 400);
      return respond({ success: true, status: data });
    }

    return respond({ error: "unknown_action" }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unexpected_error";
    return respond({ error: message }, 400);
  }
});
