import { createClient } from "npm:@supabase/supabase-js@2.105.0";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const origin = Deno.env.get("MERIDIAN_STAFF_ALLOWED_ORIGIN") || "https://connect-peer.github.io";
const headers = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin", "Content-Type": "application/json" };
const admin = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false, experimental: { passkey: true } } });
const rolesAllowed = new Set(["admin", "safety", "finance", "metrics"]);
const sha = async (v: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))].map(x => x.toString(16).padStart(2, "0")).join("");
const randomHex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, "0")).join("");
const randomDigits = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });
const fail = (message: string, status = 400) => json(status, { error: message });
const cleanEmail = (s: unknown) => String(s || "").trim().toLowerCase();
const cleanName = (s: unknown, max: number) => String(s || "").trim().replace(/\s+/g, " ").slice(0, max);

async function sendSetupEmail(to: string, code: string) {
  const key = Deno.env.get("BREVO_API_KEY"), sender = Deno.env.get("MERIDIAN_BREVO_SENDER_EMAIL");
  if (!key || !sender) throw new Error("Staff email setup is not configured. Ask the Meridian admin to finish setup.");
  const res = await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": key, "Content-Type": "application/json", accept: "application/json" }, body: JSON.stringify({ sender: { name: "Meridian", email: sender }, to: [{ email: to }], subject: "Your Meridian staff setup code", htmlContent: `<div style="font-family:Arial,sans-serif;background:#0b0b0c;color:#f4f1e8;padding:32px"><h1>MERIDIAN</h1><p>Use this one-time code to set up your Meridian staff account:</p><p style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#ffe84d">${code}</p><p>This code expires in 10 minutes. If you did not request staff access, ignore this email.</p></div>` }) });
  if (!res.ok) throw new Error("Meridian could not send the setup email. Check the Brevo sender and API key settings.");
}

async function sendStaffSigninCode(to: string, code: string) {
  const key = Deno.env.get("BREVO_API_KEY"), sender = Deno.env.get("MERIDIAN_BREVO_SENDER_EMAIL");
  if (!key || !sender) throw new Error("Staff email is not configured. Add BREVO_API_KEY and MERIDIAN_BREVO_SENDER_EMAIL to the Edge Function secrets.");
  const res = await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": key, "Content-Type": "application/json", accept: "application/json" }, body: JSON.stringify({ sender: { name: "Meridian", email: sender }, to: [{ email: to }], subject: "Your Meridian staff sign-in code", htmlContent: `<div style="font-family:Arial,sans-serif;background:#0b0b0c;color:#f4f1e8;padding:32px"><h1>MERIDIAN</h1><p>Use this one-time code to sign in to Meridian Staff:</p><p style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#ffe84d">${code}</p><p>Enter it only on the Meridian Staff website. This code can be used once and expires based on Meridian’s sign-in settings.</p><p>If you did not request this, ignore this email. Your account remains protected by your existing sign-in methods.</p></div>` }) });
  if (!res.ok) throw new Error(`Brevo rejected the sign-in email (HTTP ${res.status}). Check the API key and make sure the sender address is verified in Brevo.`);
}

async function actor(req: Request, roles: string[] = [], allowPending = false) {
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) throw new Error("Sign in to Meridian Staff first.");
  const token = auth.slice(7), userClient = createClient(URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await userClient.auth.getUser(token);
  if (authError || !authData.user) throw new Error("Your sign-in expired. Sign in again.");
  const { data: staff } = await admin.from("meridian_portal_staff_accounts").select("user_id,username,display_name,status,recovery_email").eq("user_id", authData.user.id).maybeSingle();
  if (!staff || (!allowPending && staff.status !== "active")) throw new Error("This staff account is not active.");
  const { data: grants, error } = await admin.from("meridian_portal_staff_roles").select("role").eq("user_id", staff.user_id);
  if (error) throw error;
  const assigned = (grants || []).map((x: { role: string }) => x.role);
  const effective = assigned.includes("admin") ? ["admin", "safety", "finance", "metrics"] : assigned;
  if (roles.length && !roles.some(role => effective.includes(role))) throw new Error("Your staff role does not allow this action.");
  return { user: authData.user, staff, assigned, effective };
}

async function audit(a: Awaited<ReturnType<typeof actor>>, action: string, targetType?: string, targetId?: string, details: Record<string, unknown> = {}) {
  const { error } = await admin.from("meridian_portal_staff_audit_log").insert({ actor_user_id: a.user.id, actor_username: a.staff.username, action, target_type: targetType || null, target_id: targetId || null, details });
  if (error) throw error;
}

async function applySafetyAccountAction(a: Awaited<ReturnType<typeof actor>>, userId: string, action: string, note: string) {
  const settings: Record<string, { status: string; suspendedUntil: string | null; banDuration: string | null }> = {
    warn: { status: "warned", suspendedUntil: null, banDuration: null },
    suspend: { status: "suspended", suspendedUntil: new Date(Date.now() + 24 * 60 * 60_000).toISOString(), banDuration: "24h" },
    block: { status: "suspended", suspendedUntil: null, banDuration: "876000h" },
    ban: { status: "banned", suspendedUntil: null, banDuration: "876000h" },
    restore: { status: "good_standing", suspendedUntil: null, banDuration: "none" },
  };
  const next = settings[action];
  if (!next) throw new Error("Choose a valid safety action.");
  const previous = await admin.from("meridian_user_restrictions").select("user_id,account_status,suspended_until,reason,updated_by,staff_updated_by,updated_at").eq("user_id", userId).maybeSingle();
  if (previous.error) throw previous.error;
  const auditName = action === "restore" ? "account_restored" : `account_${action === "suspend" ? "suspended" : action === "block" ? "blocked" : action === "ban" ? "banned" : "warned"}`;
  await audit(a, `${auditName}_attempted`, "member", userId, { note });
  const saved = await admin.from("meridian_user_restrictions").upsert({ user_id: userId, account_status: next.status, suspended_until: next.suspendedUntil, reason: note || null, updated_by: null, staff_updated_by: a.user.id, updated_at: new Date().toISOString() });
  if (saved.error) throw saved.error;
  if (next.banDuration) {
    const authChange = await admin.auth.admin.updateUserById(userId, { ban_duration: next.banDuration });
    if (authChange.error) {
      const rollback = previous.data
        ? await admin.from("meridian_user_restrictions").upsert(previous.data)
        : await admin.from("meridian_user_restrictions").delete().eq("user_id", userId);
      if (rollback.error) console.error("safety restriction rollback failed", { code: rollback.error.code, message: rollback.error.message });
      throw new Error(rollback.error ? "Sign-in access could not be changed and the prior moderation record could not be restored. Ask an Admin to review this account." : "Sign-in access could not be changed. The previous moderation state was restored.");
    }
  }
  await audit(a, auditName, "member", userId, { note, accountStatus: next.status, suspendedUntil: next.suspendedUntil });
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return fail("Use POST.", 405);
  if (req.headers.get("Origin") && req.headers.get("Origin") !== origin) return fail("This Meridian staff site is not allowed.", 403);
  try {
    const b = await req.json(), action = String(b.action || "");

    if (action === "send-staff-email-signin-code") {
      const username = cleanName(b.username, 40).toLowerCase(), email = cleanEmail(b.email);
      const generic = { ok: true, message: "Request received. Meridian sends a code only when the details match an active staff account and the request is within the sending limit. Check your inbox and spam folder; wait at least one minute before trying again." };
      if (!/^[a-z0-9._-]{3,40}$/.test(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(200, generic);
      const { data: target, error: targetError } = await admin.from("meridian_portal_staff_accounts").select("user_id,username,recovery_email,internal_email,status").eq("username_normalized", username).eq("recovery_email", email).maybeSingle();
      if (targetError) throw targetError;
      if (!target || target.status !== "active") return json(200, generic);
      const { data: recent, error: recentError } = await admin.from("meridian_portal_staff_audit_log").select("created_at").eq("action", "staff_email_signin_code_attempted").eq("target_id", target.user_id).gte("created_at", new Date(Date.now() - 15 * 60_000).toISOString()).order("created_at", { ascending: false }).limit(3);
      if (recentError) throw recentError;
      if ((recent || []).length >= 3 || (recent || []).some((row: { created_at: string }) => Date.now() - Date.parse(row.created_at) < 60_000)) return json(200, generic);
      const { error: auditError } = await admin.from("meridian_portal_staff_audit_log").insert({ actor_user_id: null, actor_username: "system", action: "staff_email_signin_code_attempted", target_type: "staff_account", target_id: target.user_id, details: { method: "recovery_email_code" } });
      if (auditError) throw auditError;
      const { data: generated, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email: target.internal_email });
      if (linkError) throw linkError;
      const code = String(generated?.properties?.email_otp || "");
      if (!/^\d{6}$/.test(code)) throw new Error("Meridian could not create the one-time sign-in code.");
      try {
        await sendStaffSigninCode(target.recovery_email, code);
      } catch (deliveryError) {
        await admin.from("meridian_portal_staff_audit_log").insert({ actor_user_id: null, actor_username: "system", action: "staff_email_signin_code_delivery_failed", target_type: "staff_account", target_id: target.user_id, details: { method: "recovery_email_code" } });
        const message = deliveryError instanceof Error ? deliveryError.message : "Brevo could not accept the sign-in email. Check the API key and verified sender address.";
        return fail(message, 503);
      }
      const { error: sentAuditError } = await admin.from("meridian_portal_staff_audit_log").insert({ actor_user_id: null, actor_username: "system", action: "staff_email_signin_code_sent", target_type: "staff_account", target_id: target.user_id, details: { method: "recovery_email_code" } });
      if (sentAuditError) throw sentAuditError;
      return json(200, generic);
    }

    if (action === "complete-staff-email-signin") {
      const username = cleanName(b.username, 40).toLowerCase(), email = cleanEmail(b.email), code = String(b.code || "").trim();
      if (!/^[a-z0-9._-]{3,40}$/.test(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) return fail("Enter your staff username, recovery email, and six-digit code.");
      const { data: target, error: targetError } = await admin.from("meridian_portal_staff_accounts").select("user_id,username,recovery_email,internal_email,status").eq("username_normalized", username).eq("recovery_email", email).maybeSingle();
      if (targetError) throw targetError;
      if (!target || target.status !== "active") return fail("That code is invalid or expired. Request a new one.", 401);
      const sessionClient = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data: signed, error: verifyError } = await sessionClient.auth.verifyOtp({ email: target.internal_email, token: code, type: "magiclink" });
      if (verifyError || !signed.user || !signed.session || signed.user.id !== target.user_id) return fail("That code is invalid or expired. Request a new one.", 401);
      const { error: auditError } = await admin.from("meridian_portal_staff_audit_log").insert({ actor_user_id: null, actor_username: "system", action: "staff_email_signin_succeeded", target_type: "staff_account", target_id: target.user_id, details: { method: "recovery_email_code" } });
      if (auditError) throw auditError;
      return json(200, { ok: true, session: signed.session });
    }

    if (action === "bootstrap-admin") {
      const supplied = String(b.bootstrapSecret || ""), expected = Deno.env.get("MERIDIAN_STAFF_BOOTSTRAP_SECRET") || "";
      let difference = supplied.length ^ expected.length;
      for (let i = 0; i < Math.max(supplied.length, expected.length); i++) difference |= (supplied.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
      if (!expected || supplied.length > 256 || difference !== 0) return fail("The one-time Admin setup key is not valid.", 403);
      const code=randomHex(32), {data:expiry,error}=await admin.rpc("meridian_staff_create_bootstrap_invite",{p_code_hash:await sha(code)});
      if(error)throw error;
      return json(200,{ok:true,invitationCode:code,roles:["admin"],expiresAt:expiry,message:"Copy this one-time code now. It is not shown again."});
    }

    if (action === "create-invite") {
      const a = await actor(req, ["admin"]);
      const inviteRoles = Array.isArray(b.roles) ? [...new Set(b.roles.map(String))] : [];
      if (!inviteRoles.length || inviteRoles.some(r => !rolesAllowed.has(r))) return fail("Choose one or more valid staff roles.");
      await audit(a,"staff_invite_creation_attempted","staff_invite",undefined,{roles:inviteRoles});
      const result = await createInvite(inviteRoles, a.user.id);
      if (result.status < 300) { try { await audit(a, "staff_invite_created", "staff_invite", undefined, { roles: inviteRoles }); } catch { /* keep the new one-time code visible if the follow-up audit write is unavailable */ } }
      return result;
    }

    if (action === "send-setup-code") {
      const code = String(b.inviteCode || "").trim(), username = cleanName(b.username, 40), normalized = username.toLowerCase(), displayName = cleanName(b.displayName, 80), email = cleanEmail(b.email);
      if (!/^[0-9a-f]{64}$/i.test(code) || username.length < 3 || !/^[a-z0-9._-]+$/.test(normalized) || !displayName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("Check the invitation, username, name, and recovery email.");
      const inviteHash = await sha(code), now = new Date().toISOString();
      const { data: invite, error } = await admin.from("meridian_portal_staff_invites").select("id,expires_at,used_at").eq("code_hash", inviteHash).maybeSingle();
      if (error) throw error;
      if (!invite || invite.used_at || Date.parse(invite.expires_at) <= Date.now()) return fail("That invitation is invalid, expired, or already used.", 403);
      const { data: recent, error: recentError } = await admin.from("meridian_portal_staff_setup_challenges").select("created_at").eq("recovery_email", email).gte("created_at", new Date(Date.now() - 60 * 60_000).toISOString());
      if (recentError) throw recentError;
      if ((recent || []).length >= 5 || (recent || []).some((r: { created_at: string }) => Date.now() - Date.parse(r.created_at) < 60_000)) return fail("Please wait before requesting another setup code.", 429);
      if (await admin.from("meridian_portal_staff_accounts").select("user_id").eq("username_normalized", normalized).maybeSingle().then(x => x.data)) return fail("That staff username is already taken.", 409);
      const otp = randomDigits();
      const { data: challenge, error: insertError } = await admin.from("meridian_portal_staff_setup_challenges").insert({ invite_hash: inviteHash, username, username_normalized: normalized, display_name: displayName, recovery_email: email, code_hash: await sha(otp), expires_at: new Date(Date.now() + 10 * 60_000).toISOString() }).select("id").single();
      if (insertError) throw insertError;
      try { await sendSetupEmail(email, otp); } catch(e) { await admin.from("meridian_portal_staff_setup_challenges").delete().eq("id",challenge.id); throw e; }
      return json(200, { ok: true, challengeId: challenge.id, message: "Check the recovery email for a one-time setup code." });
    }

    if(action==="admin-start-recovery"){
      const a=await actor(req,["admin"]), userId=String(b.userId||"");if(!/^[0-9a-f-]{36}$/i.test(userId))return fail("Choose a valid staff account.");
      const {data:target,error}=await admin.from("meridian_portal_staff_accounts").select("user_id,username,username_normalized,display_name,recovery_email,status").eq("user_id",userId).maybeSingle();if(error)throw error;if(!target||target.status==="suspended")return fail("Only an active or setup-pending staff account can start recovery.",409);
      const {data:recent,error:recentError}=await admin.from("meridian_portal_staff_setup_challenges").select("created_at").eq("recovery_email",target.recovery_email).gte("created_at",new Date(Date.now()-60*60_000).toISOString());if(recentError)throw recentError;if((recent||[]).length>=5)return fail("Please wait before starting another recovery request.",429);
      const code=randomDigits(), challenge=await admin.from("meridian_portal_staff_setup_challenges").insert({mode:"recovery",recovery_user_id:userId,username:target.username,username_normalized:target.username_normalized,display_name:target.display_name,recovery_email:target.recovery_email,code_hash:await sha(code),expires_at:new Date(Date.now()+10*60_000).toISOString()}).select("id").single();if(challenge.error)throw challenge.error;
      const changed=await admin.from("meridian_portal_staff_accounts").update({status:"setup_pending",updated_at:new Date().toISOString()}).eq("user_id",userId).in("status",["active","setup_pending"]);if(changed.error){await admin.from("meridian_portal_staff_setup_challenges").delete().eq("id",challenge.data.id);throw changed.error;}
      try{await sendSetupEmail(target.recovery_email,code);}catch(e){await admin.from("meridian_portal_staff_accounts").update({status:target.status,updated_at:new Date().toISOString()}).eq("user_id",userId).eq("status","setup_pending");await admin.from("meridian_portal_staff_setup_challenges").delete().eq("id",challenge.data.id);throw e;}
      await audit(a,"staff_passkey_recovery_started","staff_account",userId);return json(200,{ok:true,message:"A recovery code was sent to the staff member’s verified recovery email."});
    }

    if (action === "complete-setup" || action === "complete-recovery") {
      const code = String(b.code || "").trim();
      let challengeId=String(b.challengeId||"");
      if(action==="complete-recovery"){
        const username=cleanName(b.username,40).toLowerCase(), email=cleanEmail(b.email);
        const {data:challenge,error:lookupError}=await admin.from("meridian_portal_staff_setup_challenges").select("id").eq("mode","recovery").eq("username_normalized",username).eq("recovery_email",email).is("used_at",null).gte("expires_at",new Date().toISOString()).order("created_at",{ascending:false}).limit(1).maybeSingle();if(lookupError)throw lookupError;challengeId=challenge?.id||"";
      }
      if (!/^[0-9a-f-]{36}$/i.test(challengeId) || !/^\d{6}$/.test(code)) return fail("Enter the six-digit email code.");
      const { data: setup, error } = await admin.rpc("meridian_staff_consume_setup", { p_challenge: challengeId, p_code_hash: await sha(code) });
      if (error) throw new Error(error.message);
      const item = setup?.[0]; if (!item) throw new Error("Setup could not be verified.");
      // Supabase bcrypt password storage accepts at most 72 bytes.
      let userId:string, internalEmail:string, temporaryPassword=`${randomHex(32)}Aa1!`;
      if(item.mode==="recovery"){
        userId=item.user_id;internalEmail=item.internal_email;
        const {data:keys,error:keyError}=await admin.auth.admin.passkey.listPasskeys({userId});if(keyError)throw keyError;
        for(const key of keys||[]){const removed=await admin.auth.admin.passkey.deletePasskey({userId,passkeyId:key.id});if(removed.error)throw removed.error;}
        const {error:passwordError}=await admin.auth.admin.updateUserById(userId,{password:temporaryPassword});if(passwordError)throw passwordError;
      } else {
        const slug = item.username_normalized.replace(/[^a-z0-9._-]/g, "-");
        internalEmail = `${slug}.${randomHex(6)}@staff.meridian.invalid`;
        const { data: created, error: createError } = await admin.auth.admin.createUser({ email: internalEmail, password: temporaryPassword, email_confirm: true, app_metadata: { meridian_staff: true }, user_metadata: {} });
        if (createError || !created.user) throw createError || new Error("Could not create the staff login.");
        userId = created.user.id;
        const account = await admin.from("meridian_portal_staff_accounts").insert({ user_id: userId, username: item.username, username_normalized: item.username_normalized, display_name: item.display_name, recovery_email: item.recovery_email, internal_email: internalEmail, status: "setup_pending" });
        if (account.error) { await admin.auth.admin.deleteUser(userId); throw account.error; }
        const roleRows = item.roles.map((role: string) => ({ user_id: userId, role }));
        const grant = await admin.from("meridian_portal_staff_roles").insert(roleRows);
        if (grant.error) { await admin.auth.admin.deleteUser(userId); throw grant.error; }
        await admin.from("meridian_portal_staff_audit_log").insert({actor_user_id:userId,actor_username:item.username,action:"staff_account_setup_started",target_type:"staff_account",target_id:userId,details:{roles:item.roles}});
      }
      const sessionClient = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data: signed, error: signError } = await sessionClient.auth.signInWithPassword({ email: internalEmail, password: temporaryPassword });
      if (signError || !signed.session) { await admin.auth.admin.deleteUser(userId); throw signError || new Error("Could not start secure passkey setup."); }
      return json(200, { ok: true, session: signed.session, message: item.mode==="recovery"?"Recovery email verified. Register a new passkey to finish recovery.":"Email verified. Register your staff passkey to finish setup." });
    }

    if (action === "activate") {
      const a = await actor(req, [], true);
      if (a.staff.status === "setup_pending") {
        const { data: passkeys, error } = await admin.auth.admin.passkey.listPasskeys({ userId: a.user.id });
        if (error) throw error;
        if (!passkeys?.length) return fail("Register a passkey before finishing account setup.", 403);
        const { error: updateError } = await admin.from("meridian_portal_staff_accounts").update({ status: "active", activated_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("user_id", a.user.id).eq("status", "setup_pending");
        if (updateError) throw updateError;
      }
      const active = await actor(req);
      await audit(active, "staff_passkey_setup_completed", "staff_account", active.user.id);
      return json(200, { ok: true });
    }

    if (action === "me") {
      const a = await actor(req, [], true);
      if (a.staff.status === "setup_pending") return json(200, { setupPending: true, displayName: a.staff.display_name });
      await audit(a, "staff_signed_in", "staff_account", a.user.id);
      return json(200, { displayName: a.staff.display_name, username: a.staff.username, roles: a.effective });
    }

    if (action === "safety-search-people") {
      const a = await actor(req, ["safety"]), term = cleanName(b.query, 60).replace(/[%_*]/g, "");
      if (term.length < 2) return fail("Enter at least two characters to search.");
      const [byName, byUsername, byId] = await Promise.all([
        admin.from("profiles").select("id,username,display_name,role").ilike("display_name", `%${term}%`).limit(30),
        admin.from("profiles").select("id,username,display_name,role").ilike("username", `%${term}%`).limit(30),
        /^[0-9a-f-]{36}$/i.test(term) ? admin.from("profiles").select("id,username,display_name,role").eq("id", term).limit(1) : Promise.resolve({ data: [], error: null }),
      ]);
      for (const result of [byName, byUsername, byId]) if (result.error) throw result.error;
      const people = [...new Map([...(byName.data || []), ...(byUsername.data || []), ...(byId.data || [])].map((p: any) => [p.id, p])).values()].slice(0, 50);
      const restrictions = people.length ? await admin.from("meridian_user_restrictions").select("user_id,account_status,suspended_until,reason,updated_at").in("user_id", people.map((p: any) => p.id)) : { data: [], error: null };
      if (restrictions.error) throw restrictions.error;
      const byUser = new Map((restrictions.data || []).map((r: any) => [r.user_id, r]));
      await audit(a, "safety_people_searched", "people", undefined, { queryLength: term.length, resultCount: people.length });
      return json(200, { people: people.map((p: any) => { const restriction: any = byUser.get(p.id); return { userId: p.id, username: p.username, displayName: p.display_name, role: p.role, accountStatus: restriction?.account_status || "good_standing", suspendedUntil: restriction?.suspended_until || null, restrictionReason: restriction?.reason || null }; }) });
    }

    if (action === "safety-member-file") {
      const a = await actor(req, ["safety"]), userId = String(b.userId || "");
      if (!/^[0-9a-f-]{36}$/i.test(userId)) return fail("Choose a valid Meridian member.");
      const [profile, mentorProfile, reports, blocks, restriction] = await Promise.all([
        admin.from("profiles").select("id,username,display_name,role,grade,avatar_url,profile_banner_url").eq("id", userId).maybeSingle(),
        admin.from("tutor_profiles").select("headline,subjects,guidance_strengths,guidance_goals,guidance_exams,guidance_languages,board,city_tier,study_style,advises_best,advises_not,lessons_learned").eq("user_id", userId).maybeSingle(),
        admin.from("reports").select("id,reporter_id,reported_user_id,category,reason,details,status,created_at").or(`reporter_id.eq.${userId},reported_user_id.eq.${userId}`).order("created_at", { ascending: false }).limit(50),
        admin.from("meridian_user_blocks").select("blocker_id,blocked_id,created_at").or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`).order("created_at", { ascending: false }).limit(50),
        admin.from("meridian_user_restrictions").select("account_status,suspended_until,reason,updated_at").eq("user_id", userId).maybeSingle(),
      ]);
      for (const result of [profile, mentorProfile, reports, blocks, restriction]) if (result.error) throw result.error;
      if (!profile.data) return fail("This Meridian member could not be found.", 404);
      const counterpartIds = [...new Set([
        ...(reports.data || []).flatMap((r: any) => [r.reporter_id, r.reported_user_id]),
        ...(blocks.data || []).flatMap((r: any) => [r.blocker_id, r.blocked_id]),
      ].filter((id: string) => id && id !== userId))];
      const counterparts = counterpartIds.length ? await admin.from("profiles").select("id,username,display_name,role").in("id", counterpartIds) : { data: [], error: null };
      if (counterparts.error) throw counterparts.error;
      const names = new Map((counterparts.data || []).map((p: any) => [p.id, p]));
      const events = [
        ...(reports.data || []).map((r: any) => {
          const counterpartId = r.reporter_id === userId ? r.reported_user_id : r.reporter_id;
          const counterpart: any = counterpartId ? names.get(counterpartId) : null;
          return { type: "report", id: r.id, memberId: userId, counterpartId: counterpartId || null, counterpartName: counterpart?.display_name || counterpart?.username || null, counterpartUsername: counterpart?.username || null, category: r.category, reason: r.reason, details: r.details, status: r.status, createdAt: r.created_at };
        }),
        ...(blocks.data || []).map((r: any) => {
          const counterpartId = r.blocker_id === userId ? r.blocked_id : r.blocker_id;
          const counterpart: any = names.get(counterpartId);
          return { type: "block", id: `${r.blocker_id}:${r.blocked_id}`, memberId: userId, counterpartId, counterpartName: counterpart?.display_name || counterpart?.username || "Meridian member", counterpartUsername: counterpart?.username || null, direction: r.blocker_id === userId ? "Blocked by this member" : "Blocked this member", createdAt: r.created_at };
        }),
      ].sort((x: any, y: any) => Date.parse(y.createdAt) - Date.parse(x.createdAt));
      await audit(a, "safety_member_file_viewed", "member", userId, { relatedReports: (reports.data || []).length, relatedBlocks: (blocks.data || []).length });
      return json(200, { profile: profile.data, mentorProfile: mentorProfile.data, restriction: restriction.data, events });
    }

    if (action === "safety-review-chat") {
      const a = await actor(req, ["safety"]), memberId = String(b.memberId || ""), counterpartId = String(b.counterpartId || ""), triggerType = String(b.triggerType || ""), triggerId = String(b.triggerId || ""), note = cleanName(b.note, 500);
      if (!/^[0-9a-f-]{36}$/i.test(memberId) || !/^[0-9a-f-]{36}$/i.test(counterpartId) || memberId === counterpartId || !["report", "block"].includes(triggerType) || note.length < 5) return fail("Choose a valid report or block and add a review reason.");
      let validTrigger = false, verifiedTriggerId = triggerId;
      if (triggerType === "report" && /^[0-9a-f-]{36}$/i.test(triggerId)) {
        const report = await admin.from("reports").select("id,reporter_id,reported_user_id").eq("id", triggerId).maybeSingle();
        if (report.error) throw report.error;
        validTrigger = !!report.data && ((report.data.reporter_id === memberId && report.data.reported_user_id === counterpartId) || (report.data.reporter_id === counterpartId && report.data.reported_user_id === memberId));
      } else if (triggerType === "block") {
        const block = await admin.from("meridian_user_blocks").select("blocker_id,blocked_id").or(`and(blocker_id.eq.${memberId},blocked_id.eq.${counterpartId}),and(blocker_id.eq.${counterpartId},blocked_id.eq.${memberId})`).limit(1).maybeSingle();
        if (block.error) throw block.error;
        validTrigger = !!block.data;
        if (block.data) verifiedTriggerId = `${block.data.blocker_id}:${block.data.blocked_id}`;
      }
      if (!validTrigger) return fail("Chat review is available only for a real report or block between these members.", 403);
      const sessions = await admin.from("peer_sessions").select("id,learner_id,mentor_id,starts_at,ends_at,status").or(`and(learner_id.eq.${memberId},mentor_id.eq.${counterpartId}),and(learner_id.eq.${counterpartId},mentor_id.eq.${memberId})`).order("starts_at", { ascending: false }).limit(10);
      if (sessions.error) throw sessions.error;
      await audit(a, "safety_chat_evidence_viewed", "member_pair", `${memberId}:${counterpartId}`, { triggerType, triggerId: verifiedTriggerId, reason: note, sessions: (sessions.data || []).length });
      const sessionIds = (sessions.data || []).map((s: any) => s.id);
      const messages = sessionIds.length ? await admin.from("peer_session_messages").select("id,session_id,sender_id,content,attachment_path,attachment_name,attachment_type,created_at").in("session_id", sessionIds).order("created_at", { ascending: false }).limit(200) : { data: [], error: null };
      if (messages.error) throw messages.error;
      const senderIds = [...new Set((messages.data || []).map((m: any) => m.sender_id))];
      const senders = senderIds.length ? await admin.from("profiles").select("id,display_name,username").in("id", senderIds) : { data: [], error: null };
      if (senders.error) throw senders.error;
      const senderNames = new Map((senders.data || []).map((p: any) => [p.id, p]));
      const sessionDates = new Map((sessions.data || []).map((s: any) => [s.id, s.starts_at]));
      const evidence = await Promise.all((messages.data || []).map(async (m: any) => {
        let attachmentUrl = null;
        if (m.attachment_path) {
          const signed = await admin.storage.from("session-chat-files").createSignedUrl(m.attachment_path, 300);
          if (!signed.error) attachmentUrl = signed.data.signedUrl;
        }
        const sender: any = senderNames.get(m.sender_id) || {};
        return { id: m.id, sessionId: m.session_id, sessionStartsAt: sessionDates.get(m.session_id) || null, senderId: m.sender_id, senderName: sender.display_name || sender.username || "Meridian member", content: m.content, attachmentName: m.attachment_name, attachmentType: m.attachment_type, attachmentUrl, createdAt: m.created_at };
      }));
      return json(200, { sessions: sessions.data || [], messages: evidence.reverse(), limited: (messages.data || []).length >= 200 });
    }

    if (action === "safety-content-feed") {
      const a = await actor(req, ["safety"]);
      const [posts, doubts] = await Promise.all([
        admin.from("posts").select("id,author_id,content,media_url,media_type,created_at").order("created_at", { ascending: false }).limit(50),
        admin.from("doubts").select("id,author_id,title,body,subject,created_at").order("created_at", { ascending: false }).limit(50),
      ]);
      if (posts.error || doubts.error) throw posts.error || doubts.error;
      const ids = [...new Set([...(posts.data || []).map((x: any) => x.author_id), ...(doubts.data || []).map((x: any) => x.author_id)])];
      const profiles = ids.length ? await admin.from("profiles").select("id,display_name,username").in("id", ids) : { data: [], error: null };
      if (profiles.error) throw profiles.error;
      const names = new Map((profiles.data || []).map((p: any) => [p.id, p]));
      const postItems = await Promise.all((posts.data || []).map(async (x: any) => {
        let mediaUrl = /^https:\/\//i.test(x.media_url || "") ? x.media_url : null;
        if (x.media_url && !mediaUrl) { const signed = await admin.storage.from("post-media").createSignedUrl(x.media_url, 180); mediaUrl = signed.error ? null : signed.data.signedUrl; }
        const person: any = names.get(x.author_id) || {};
        return { id: x.id, type: "post", authorId: x.author_id, author: person.display_name || person.username || "Meridian member", username: person.username, text: x.content, mediaUrl, mediaType: x.media_type, createdAt: x.created_at };
      }));
      const doubtItems = (doubts.data || []).map((x: any) => { const person: any = names.get(x.author_id) || {}; return { id: x.id, type: "doubt", authorId: x.author_id, author: person.display_name || person.username || "Meridian member", username: person.username, subject: x.subject, text: x.body || x.title, createdAt: x.created_at }; });
      const items = [...postItems, ...doubtItems].sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt));
      await audit(a, "safety_content_feed_viewed", "community_content", undefined, { posts: postItems.length, doubts: doubtItems.length });
      return json(200, { items });
    }

    if (action === "safety-account-action") {
      const a = await actor(req, ["safety"]), userId = String(b.userId || ""), moderation = String(b.moderation || ""), note = cleanName(b.note, 500);
      if (!/^[0-9a-f-]{36}$/i.test(userId) || !["warn", "suspend", "block", "ban", "restore"].includes(moderation)) return fail("Choose a valid person and safety action.");
      if (note.length < 5) return fail("Add a short reason for this safety action.");
      const target = await admin.from("profiles").select("id").eq("id", userId).maybeSingle();
      if (target.error) throw target.error;
      if (!target.data) return fail("This Meridian account could not be found.", 404);
      const staffTarget = await admin.from("meridian_portal_staff_accounts").select("user_id").eq("user_id", userId).maybeSingle();
      if (staffTarget.error) throw staffTarget.error;
      if (staffTarget.data) return fail("Staff accounts must be managed in the Admin workspace.", 409);
      await applySafetyAccountAction(a, userId, moderation, note);
      return json(200, { ok: true });
    }

    if (action === "safety-remove-content") {
      const a = await actor(req, ["safety"]), id = String(b.id || ""), type = String(b.type || ""), note = cleanName(b.note, 500);
      if (!/^[0-9a-f-]{36}$/i.test(id) || !["post", "doubt"].includes(type)) return fail("Choose a valid post or doubt.");
      if (note.length < 5) return fail("Add a short reason for removing this content.");
      const table = type === "post" ? "posts" : "doubts";
      const selected = type === "post"
        ? await admin.from(table).select("id,author_id,media_url").eq("id", id).maybeSingle()
        : await admin.from(table).select("id,author_id").eq("id", id).maybeSingle();
      if (selected.error) throw selected.error;
      if (!selected.data) return fail("This content has already been removed.", 404);
      const mediaPath = type === "post" && selected.data.media_url && !/^https:\/\//i.test(selected.data.media_url) ? selected.data.media_url : null;
      await audit(a, "community_content_removal_attempted", type, id, { authorId: selected.data.author_id, note });
      const deleted = await admin.from(table).delete().eq("id", id).select("id").maybeSingle();
      if (deleted.error) throw deleted.error;
      if (!deleted.data) return fail("This content was changed before it could be removed. Refresh the feed.", 409);
      let mediaRemoved = true;
      if (mediaPath) { const removed = await admin.storage.from("post-media").remove([mediaPath]); mediaRemoved = !removed.error; if (removed.error) console.error("moderated post media cleanup failed", { code: removed.error.code, message: removed.error.message }); }
      await audit(a, "community_content_removed", type, id, { authorId: selected.data.author_id, note, mediaRemoved });
      return json(200, { ok: true, mediaRemoved });
    }

    if (action === "safety-queue") {
      const a = await actor(req, ["safety"]);
      const [profiles, safety, requests, reports, achievements] = await Promise.all([
        admin.from("profiles").select("id,display_name,role,grade"),
        admin.from("meridian_account_safety").select("user_id,guardian_name,guardian_contact,guardian_contact_type,guardian_consent_verified_at,mentor_cleared_for_minors"),
        admin.from("tutor_verification_requests").select("id,user_id,status,submitted_at").order("submitted_at", { ascending: false }),
        admin.from("reports").select("id,reporter_id,reported_user_id,category,reason,details,severity,is_auto_flagged,status,created_at,reviewer_note,action_taken").order("created_at", { ascending: false }).limit(100),
        admin.from("mentor_achievements").select("id,user_id,category,title,issuer,achievement_year,public_summary,evidence_path,status,created_at").eq("status", "pending").order("created_at", { ascending: true }).limit(100),
      ]);
      for (const r of [profiles,safety,requests,reports,achievements]) if (r.error) throw r.error;
      const latest = new Map<string, any>();
      for (const r of requests.data || []) if (!latest.has(r.user_id)) latest.set(r.user_id, r);
      const profileById = new Map((profiles.data || []).map((p: any) => [p.id,p]));
      const safetyById = new Map((safety.data || []).map((s: any) => [s.user_id,s]));
      const guardianConsent = (profiles.data || []).flatMap((p: any) => {
        const s: any = safetyById.get(p.id), learner = ["learner","student","both"].includes(p.role), mentor = ["mentor","tutor","both"].includes(p.role);
        if ((!learner && !mentor) || s?.guardian_consent_verified_at) return [];
        const contactType = ["email","phone"].includes(s?.guardian_contact_type) ? s.guardian_contact_type : "other";
        return [{ userId:p.id, displayName:p.display_name, grade:p.grade, memberType:learner&&mentor?"Learner and mentor":mentor?"Mentor":"Learner", contactType, hasGuardianDetails:Boolean(s?.guardian_name&&s?.guardian_contact) }];
      });
      const clearance = (profiles.data || []).filter((p: any) => ["mentor","both","tutor"].includes(p.role)).flatMap((p: any) => {
        const s: any = safetyById.get(p.id), v = latest.get(p.id);
        // Verified status means the reviewer checked both documents. The existing
        // learner flow deletes private files after verification for data minimization.
        if (!s?.guardian_consent_verified_at || s.mentor_cleared_for_minors || v?.status !== "verified") return [];
        return [{ mentorId:p.id, displayName:p.display_name, grade:p.grade, guardianConsentVerified:true, documentsVerified:true }];
      });
      const pending = (requests.data||[]).filter((r:any)=>r.status==="pending");
      const pendingIds = [...new Set(pending.map((r:any)=>r.user_id))];
      const pendingDocs = await admin.from("tutor_verification_documents").select("request_id,document_type,storage_path").in("request_id",pending.map((r:any)=>r.id));
      if(pendingDocs.error) throw pendingDocs.error;
      const applications = await Promise.all(pending.map(async (r:any)=>{
        const p:any=profileById.get(r.user_id)||{}, items=(pendingDocs.data||[]).filter((d:any)=>d.request_id===r.id);
        const files=await Promise.all(items.map(async(d:any)=>{const signed=await admin.storage.from("tutor-verification").createSignedUrl(d.storage_path,180);return {type:d.document_type,url:signed.error?null:signed.data.signedUrl};}));
        return {requestId:r.id,mentorId:r.user_id,name:p.display_name||"Learner",grade:p.grade,submittedAt:r.submitted_at,files};
      }));
      await audit(a,"safety_queues_viewed","safety_queue",undefined,{pendingMentorApplications:applications.length,guardianConsentQueue:guardianConsent.length,clearanceQueue:clearance.length});
      const achievementReviews=await Promise.all((achievements.data||[]).map(async(x:any)=>{const signed=await admin.storage.from("mentor-achievements").createSignedUrl(x.evidence_path,180);const {evidence_path,...safe}=x;return {...safe,evidenceUrl:signed.error?null:signed.data.signedUrl,mentorName:profileById.get(x.user_id)?.display_name||"Mentor"};}));
      const safeReports=(reports.data||[]).map((x:any)=>{const {reporter_id,reported_user_id,...safe}=x;return {...safe,reporterId:reporter_id,reportedUserId:reported_user_id,reporterName:profileById.get(reporter_id)?.display_name||"Meridian member",reportedName:reported_user_id?(profileById.get(reported_user_id)?.display_name||"Meridian member"):"Content report"};});
      return json(200, { clearance, applications, guardianConsent, reports:safeReports, achievements:achievementReviews });
    }

    if (action === "safety-confirm-guardian-consent") {
      const a = await actor(req, ["safety"]), userId = String(b.userId || ""), method = String(b.method || ""), note = cleanName(b.note, 500);
      const methods = new Set(["email_reply","phone_call","in_person","other_documented"]);
      if (!/^[0-9a-f-]{36}$/i.test(userId) || !methods.has(method) || b.guardianApproved !== true || note.length < 5) return fail("Confirm the guardian’s approval, choose a verification method, and add a short audit reference.");
      const [profileResult, safetyResult] = await Promise.all([
        admin.from("profiles").select("id,role").eq("id", userId).maybeSingle(),
        admin.from("meridian_account_safety").select("user_id,guardian_name,guardian_contact,guardian_contact_type,guardian_consent_verified_at").eq("user_id", userId).maybeSingle(),
      ]);
      if (profileResult.error || safetyResult.error) throw profileResult.error || safetyResult.error;
      const profile = profileResult.data, safety = safetyResult.data;
      if (!profile || !["learner","student","mentor","both","tutor"].includes(profile.role)) return fail("Guardian confirmation is only available for learner and mentor accounts.", 404);
      if (userId === a.user.id) return fail("A Safety reviewer cannot record guardian consent for their own account.", 403);
      if (!safety?.guardian_name || !safety?.guardian_contact) return fail("Guardian name and contact must be on the account before consent can be recorded.", 409);
      if (safety.guardian_consent_verified_at) return fail("Guardian consent is already recorded. Refresh the Safety queue.", 409);
      if (method === "email_reply" && safety.guardian_contact_type !== "email") return fail("The account does not have an email guardian contact on file.", 409);
      if (method === "phone_call" && safety.guardian_contact_type !== "phone") return fail("The account does not have a phone guardian contact on file.", 409);
      await audit(a, "guardian_consent_staff_confirmation_attempted", "member", userId, { method, verificationReference: note });
      const { data: updated, error: updateError } = await admin.from("meridian_account_safety")
        .update({ guardian_consent_verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("user_id", userId).is("guardian_consent_verified_at", null)
        .select("user_id,guardian_consent_verified_at").maybeSingle();
      if (updateError) throw updateError;
      if (!updated) return fail("Another reviewer already recorded guardian consent. Refresh the Safety queue.", 409);
      await audit(a, "guardian_consent_staff_confirmed", "member", userId, { method, verificationReference: note, guardianApproved: true, guardianContactType: safety.guardian_contact_type, verifiedAt: updated.guardian_consent_verified_at });
      return json(200, { ok: true, verifiedAt: updated.guardian_consent_verified_at });
    }

    if(action==="review-mentor-application"){
      const a=await actor(req,["safety"]), requestId=String(b.requestId||""), decision=String(b.decision||""), note=cleanName(b.note,500);
      if(!/^[0-9a-f-]{36}$/i.test(requestId)||!["verified","rejected"].includes(decision))return fail("Choose a valid mentor application decision.");
      if(decision==="rejected" && note.length<5)return fail("Enter a reason the mentor can see (at least 5 characters).");
      const {data:row,error:readError}=await admin.from("tutor_verification_requests").select("id,user_id,status").eq("id",requestId).maybeSingle();if(readError)throw readError;if(!row||row.status!=="pending")return fail("This mentor application is no longer waiting.",409);
      const {data:docs,error:docError}=await admin.from("tutor_verification_documents").select("id,document_type,storage_path").eq("request_id",requestId);if(docError)throw docError;
      if(!(docs||[]).some((d:any)=>d.document_type==="school_id")||!(docs||[]).some((d:any)=>d.document_type==="fee_receipt"))return fail("Both school documents are required before a decision.",409);
      await audit(a,`mentor_application_${decision}_attempted`,"mentor_verification",requestId,{mentorId:row.user_id,note});
      const {data:updated,error:updateError}=await admin.from("tutor_verification_requests").update({status:decision,reviewed_at:new Date().toISOString(),staff_reviewed_by:a.user.id,review_feedback:decision==="rejected"?note:null}).eq("id",requestId).eq("status","pending").select("id").maybeSingle();if(updateError)throw updateError;if(!updated)return fail("Another reviewer has already handled this application.",409);
      await audit(a,`mentor_application_${decision}`,"mentor_verification",requestId,{mentorId:row.user_id,note});
      const removed=await admin.storage.from("tutor-verification").remove((docs||[]).map((d:any)=>d.storage_path));
      if(!removed.error){const deleted=await admin.from("tutor_verification_documents").delete().eq("request_id",requestId);if(deleted.error)throw deleted.error;}
      return json(200,{ok:true,privateFilesRemoved:!removed.error});
    }

    if (action === "review-clearance") {
      const a = await actor(req, ["safety"]), mentorId = String(b.mentorId || ""), decision = String(b.decision || ""), note = cleanName(b.note,500);
      if (!/^[0-9a-f-]{36}$/i.test(mentorId) || !["approved","rejected"].includes(decision)) return fail("Choose an eligible mentor and a review decision.");
      // Recheck the prerequisites immediately before changing clearance.
      const [s, latest, prof] = await Promise.all([
        admin.from("meridian_account_safety").select("guardian_consent_verified_at,mentor_cleared_for_minors").eq("user_id",mentorId).maybeSingle(),
        admin.from("tutor_verification_requests").select("id,status").eq("user_id",mentorId).order("submitted_at",{ascending:false}).limit(1).maybeSingle(),
        admin.from("profiles").select("id,role").eq("id",mentorId).maybeSingle()
      ]);
      if (s.error||latest.error||prof.error) throw s.error||latest.error||prof.error;
      if (!s.data?.guardian_consent_verified_at || latest.data?.status!=="verified" || !prof.data || !["mentor","both","tutor"].includes(prof.data.role)) return fail("Guardian consent or verified school documents are no longer eligible.",409);
      await audit(a,`mentor_clearance_${decision}_attempted`,`mentor`,mentorId,{note});
      const { data: updated, error } = await admin.from("meridian_account_safety").update({ mentor_cleared_for_minors:decision==="approved", updated_at:new Date().toISOString() }).eq("user_id",mentorId).select("user_id").maybeSingle();
      if (error) throw error;
      if (!updated) return fail("This mentor’s safety record could not be found. Refresh the clearance list and try again.",404);
      await audit(a, `mentor_clearance_${decision}`, "mentor", mentorId, { note });
      return json(200,{ok:true});
    }

    if (action === "review-achievement") {
      const a = await actor(req,["safety"]), id=String(b.id||""), decision=String(b.decision||"");
      if (!/^[0-9a-f-]{36}$/i.test(id)||!["approved","rejected"].includes(decision)) return fail("Choose a valid achievement review decision.");
      const { data: row, error: readError } = await admin.from("mentor_achievements").select("id,user_id,status").eq("id",id).maybeSingle();
      if (readError) throw readError; if (!row) return fail("Achievement not found.",404);
      await audit(a,`achievement_${decision}_attempted`,`achievement`,id,{mentorId:row.user_id});
      const { data:updated,error } = await admin.from("mentor_achievements").update({ status:decision, reviewed_at:new Date().toISOString(), staff_reviewed_by:a.user.id }).eq("id",id).eq("status","pending").select("id").maybeSingle();
      if (error) throw error;if(!updated)return fail("Another reviewer has already handled this achievement.",409);
      await audit(a,`achievement_${decision}`,"achievement",id,{mentorId:row.user_id}); return json(200,{ok:true});
    }

    if (action === "finance-ledger") {
      const a=await actor(req,["finance"]);
      const [financial, sessions, profiles] = await Promise.all([
        admin.from("meridian_session_financials").select("session_id,gross_inr,platform_fee_inr,mentor_amount_inr,payout_status,razorpay_transfer_id,updated_at").order("updated_at",{ascending:false}).limit(300),
        admin.from("peer_sessions").select("id,mentor_id,starts_at,status,payment_status,razorpay_payment_id"),
        admin.from("profiles").select("id,display_name")
      ]);
      for(const x of [financial,sessions,profiles]) if(x.error) throw x.error;
      await audit(a,"finance_ledger_viewed","finance_ledger",undefined,{rows:financial.data?.length||0});
      const ss=new Map((sessions.data||[]).map((x:any)=>[x.id,x])), pp=new Map((profiles.data||[]).map((x:any)=>[x.id,x.display_name]));
      return json(200,{rows:(financial.data||[]).map((f:any)=>{const s:any=ss.get(f.session_id);return {...f,starts_at:s?.starts_at??null,session_status:s?.status??"unknown",payment_status:s?.payment_status??"unknown",mentor_name:s?pp.get(s.mentor_id)||"Mentor":"Mentor"}})});
    }

    if (action === "metrics") {
      const a=await actor(req,["metrics"]);
      const trendStart = new Date(); trendStart.setUTCHours(0,0,0,0); trendStart.setUTCDate(trendStart.getUTCDate()-29);
      const [total,recent,dailyRows,openReports,availableMentors,learners,mentors,...statusRows] = await Promise.all([
        admin.from("peer_sessions").select("id",{count:"exact",head:true}),
        admin.from("peer_sessions").select("id",{count:"exact",head:true}).gte("created_at",new Date(Date.now()-30*864e5).toISOString()),
        admin.from("peer_sessions").select("created_at").gte("created_at",trendStart.toISOString()),
        admin.from("reports").select("id",{count:"exact",head:true}).in("status",["new","open","pending"]),
        admin.from("tutor_profiles").select("user_id",{count:"exact",head:true}).eq("is_available",true),
        admin.from("profiles").select("id",{count:"exact",head:true}).in("role",["learner","student","both"]),
        admin.from("profiles").select("id",{count:"exact",head:true}).in("role",["mentor","both","tutor"]),
        ...["pending","confirmed","declined","cancelled","completed","no_show"].map(status=>admin.from("peer_sessions").select("id",{count:"exact",head:true}).eq("status",status))
      ]);
      for(const x of [total,recent,dailyRows,openReports,availableMentors,learners,mentors,...statusRows]) if(x.error) throw x.error;
      const statuses:Record<string,number>={};["pending","confirmed","declined","cancelled","completed","no_show"].forEach((status,i)=>statuses[status]=statusRows[i].count||0);
      const dailySessions=Array.from({length:30},(_,i)=>{const day=new Date(trendStart);day.setUTCDate(day.getUTCDate()+i);return {date:day.toISOString().slice(0,10),count:0};});
      const dailyIndex=new Map(dailySessions.map((x,i)=>[x.date,i]));
      for(const row of dailyRows.data||[]){const index=dailyIndex.get(String(row.created_at).slice(0,10));if(index!==undefined)dailySessions[index].count++;}
      await audit(a,"metrics_viewed","metrics_dashboard");
      return json(200,{sessionsTotal:total.count||0,sessionsLast30Days:recent.count||0,dailySessions,sessionStatuses:statuses,openReports:openReports.count||0,availableMentors:availableMentors.count||0,learnerAccounts:learners.count||0,mentorAccounts:mentors.count||0});
    }

    if (action === "admin-staff") {
      const a=await actor(req,["admin"]);
      const routineAuditActions=["staff_signed_in","safety_queues_viewed","finance_ledger_viewed","metrics_viewed","staff_roster_viewed"];
      const auditCutoff=new Date(Date.now()-90*24*60*60*1000).toISOString();
      const prunedAudit=await admin.from("meridian_portal_staff_audit_log").delete().in("action",routineAuditActions).lt("created_at",auditCutoff);
      if(prunedAudit.error)throw prunedAudit.error;
      await audit(a,"staff_roster_viewed","staff_roster");
      const [accounts,roles,activity] = await Promise.all([admin.from("meridian_portal_staff_accounts").select("user_id,username,display_name,recovery_email,status,created_at,activated_at").order("created_at"),admin.from("meridian_portal_staff_roles").select("user_id,role,granted_at"),admin.from("meridian_portal_staff_audit_log").select("actor_username,action,target_type,target_id,details,created_at").order("created_at",{ascending:false}).limit(100)]);
      if(accounts.error||roles.error||activity.error) throw accounts.error||roles.error||activity.error;
      return json(200,{staff:(accounts.data||[]).map((s:any)=>({...s,roles:(roles.data||[]).filter((r:any)=>r.user_id===s.user_id).map((r:any)=>r.role)})),activity:activity.data||[]});
    }

    if(action==="admin-set-staff-role"){
      const a=await actor(req,["admin"]), userId=String(b.userId||""), role=String(b.role||""), grant=Boolean(b.grant);
      if(!/^[0-9a-f-]{36}$/i.test(userId)||!rolesAllowed.has(role))return fail("Choose a valid staff account and role.");
      const target=await admin.from("meridian_portal_staff_accounts").select("username,status").eq("user_id",userId).maybeSingle();if(target.error)throw target.error;if(!target.data)return fail("Staff account not found.",404);
      const currentRole=await admin.from("meridian_portal_staff_roles").select("role").eq("user_id",userId).eq("role",role).maybeSingle();if(currentRole.error)throw currentRole.error;
      if(!grant && role==="admin" && currentRole.data){
        const activeAdmins=await admin.from("meridian_portal_staff_roles").select("user_id,meridian_portal_staff_accounts!inner(status)").eq("role","admin").eq("meridian_portal_staff_accounts.status","active");if(activeAdmins.error)throw activeAdmins.error;
        if((activeAdmins.data||[]).length<=1)return fail("The only active Admin cannot lose Admin access.",409);
      }
      await audit(a,grant?"staff_role_grant_attempted":"staff_role_revoke_attempted","staff_account",userId,{role});
      const result=grant?await admin.from("meridian_portal_staff_roles").upsert({user_id:userId,role,granted_by:a.user.id}):await admin.from("meridian_portal_staff_roles").delete().eq("user_id",userId).eq("role",role);
      if(result.error)throw result.error;await audit(a,grant?"staff_role_granted":"staff_role_revoked","staff_account",userId,{role});return json(200,{ok:true});
    }

    if(action==="admin-set-staff-status"){
      const a=await actor(req,["admin"]), userId=String(b.userId||""), status=String(b.status||"");
      if(!/^[0-9a-f-]{36}$/i.test(userId)||!["active","suspended"].includes(status))return fail("Choose a valid staff account status.");
      const target=await admin.from("meridian_portal_staff_accounts").select("username,status").eq("user_id",userId).maybeSingle();if(target.error)throw target.error;if(!target.data)return fail("Staff account not found.",404);
      if(status==="suspended"){
        const isAdmin=await admin.from("meridian_portal_staff_roles").select("user_id").eq("user_id",userId).eq("role","admin").maybeSingle();if(isAdmin.error)throw isAdmin.error;
        if(isAdmin.data){const activeAdmins=await admin.from("meridian_portal_staff_roles").select("user_id,meridian_portal_staff_accounts!inner(status)").eq("role","admin").eq("meridian_portal_staff_accounts.status","active");if(activeAdmins.error)throw activeAdmins.error;if((activeAdmins.data||[]).length<=1)return fail("The only active Admin cannot be suspended.",409);}
      }
      await audit(a,`staff_account_${status}_attempted`,"staff_account",userId);
      const {error}=await admin.from("meridian_portal_staff_accounts").update({status,updated_at:new Date().toISOString()}).eq("user_id",userId);if(error)throw error;await audit(a,`staff_account_${status}`,"staff_account",userId);return json(200,{ok:true});
    }

    if (action === "resolve-report") {
      const a=await actor(req,["safety"]), id=String(b.id||""), note=cleanName(b.note,500), moderation=String(b.moderation||"resolve");
      if(!/^[0-9a-f-]{36}$/i.test(id)) return fail("Choose a valid report.");
      if(!["warn","suspend","block","ban","resolve"].includes(moderation)) return fail("Choose a valid report action.");
      const {data:report,error:readError}=await admin.from("reports").select("id,status").eq("id",id).maybeSingle();
      if(readError) throw readError; if(!report) return fail("Report not found.",404);
      const full=await admin.from("reports").select("reported_user_id").eq("id",id).single();if(full.error)throw full.error;
      if(full.data.reported_user_id && moderation!=="resolve"){
        const staffTarget=await admin.from("meridian_portal_staff_accounts").select("user_id").eq("user_id",full.data.reported_user_id).maybeSingle();
        if(staffTarget.error)throw staffTarget.error;if(staffTarget.data)return fail("Staff accounts must be managed in the Admin workspace.",409);
      }
      if (report.status !== "new") return fail("This report has already been reviewed. Refresh the Safety queue.",409);
      await audit(a,`report_${moderation}_attempted`,"report",id,{note});
      // Apply the restriction first. If that fails, leave the report in the
      // queue so staff can retry instead of silently closing it.
      if(full.data.reported_user_id && moderation!=="resolve") await applySafetyAccountAction(a,full.data.reported_user_id,moderation,note);
      const {data:reviewed,error}=await admin.from("reports").update({status:"reviewed",action_taken:moderation,reviewer_note:note,staff_reviewed_by:a.user.id}).eq("id",id).eq("status","new").select("id").maybeSingle();
      if(error) throw error;
      if(!reviewed) return fail("The safety action was applied, but this report changed before it could be closed. Refresh the Safety queue.",409);
      await audit(a,`report_${moderation}`,"report",id,{note}); return json(200,{ok:true});
    }

    return fail("Choose a supported Meridian staff action.",400);
  } catch (e) {
    const detail = e && typeof e === "object" ? e as { message?: unknown; code?: unknown } : undefined;
    const errorCode = typeof detail?.code === "string" ? detail.code : "";
    const errorMessage = typeof detail?.message === "string" ? detail.message : "";
    console.error("meridian-staff request failed", {
      code: errorCode || undefined,
      message: errorMessage.slice(0, 300) || undefined,
      errorType: e instanceof Error ? e.name : "UnknownError",
    });
    if (errorCode === "42703" || errorCode === "42P01") {
      return fail("The staff moderation database is missing required columns or tables. Apply the latest Meridian Staff moderation migration, then retry.", 500);
    }
    if (errorCode === "42501") {
      return fail("The staff moderation database permissions are incomplete. Apply the latest Meridian Staff moderation migration, then retry.", 500);
    }
    if (e instanceof Error && (e.message === "Sign in to Meridian Staff first." || e.message === "Your sign-in expired. Sign in again." || e.message === "This staff account is not active." || e.message === "Your staff role does not allow this action.")) {
      return fail(e.message, 401);
    }
    return fail("Meridian could not complete that request.", 500);
  }
});

async function createInvite(inviteRoles: string[], createdBy: string | null) {
  const code = randomHex(32), expiresAt = new Date(Date.now() + 48 * 60 * 60_000).toISOString();
  const { error } = await admin.from("meridian_portal_staff_invites").insert({ code_hash: await sha(code), roles: inviteRoles, created_by: createdBy, expires_at: expiresAt });
  if (error) throw error;
  return json(200, { ok: true, invitationCode: code, roles: inviteRoles, expiresAt, message: "Copy this one-time code now. It is not shown again." });
}
