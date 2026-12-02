(() => {
  const cfg = window.MERIDIAN_STAFF_CONFIG;
  // Staff access must begin with a passkey ceremony on every fresh page load.
  // Keep Supabase sessions in memory only; never restore one from browser storage.
  const supabase = window.supabase.createClient(cfg.supabaseUrl, cfg.publishableKey, { auth: { experimental: { passkey: true }, persistSession: false } });
  const $ = (s) => document.querySelector(s), esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  let current = null, setupChallenge = null;
  async function api(action, payload = {}) { const { data, error } = await supabase.functions.invoke(cfg.functionName, { body: { action, ...payload } }); if (error) { let message = error.message; try { message = (await error.context.json()).error || message; } catch {} throw new Error(message); } if (data?.error) throw new Error(data.error); return data || {}; }
  function message(id, text, bad = false) { const el = $(id); el.textContent = text; el.classList.toggle("error", bad); }
  function busy(button, run) { return async event => { event?.preventDefault?.(); button.disabled = true; try { await run(event); } catch (e) { message("#login-message", e.message || "Something went wrong.", true); } finally { button.disabled = false; } }; }
  function showWorkspace(profile) {
    current = profile; $("#login-panel").hidden = true; $("#workspace").hidden = false; $("#account").hidden = false; $("#staff-name").textContent = profile.displayName;
    $("#role-badges").innerHTML = profile.roles.map(r => `<span class="badge">${esc(r)}</span>`).join("");
    const entries = [["safety","Safety"],["finance","Finance"],["metrics","Metrics"],["admin","Admin"]].filter(([r]) => profile.roles.includes(r));
    $("#nav").innerHTML = entries.map(([r,label],i) => `<button data-area="${r}" aria-current="${i===0}">${label}</button>`).join("");
    $("#nav").querySelectorAll("button").forEach(btn => btn.addEventListener("click", () => { $("#nav").querySelectorAll("button").forEach(x => x.setAttribute("aria-current", String(x===btn))); loadArea(btn.dataset.area); }));
    if (entries.length) loadArea(entries[0][0]);
  }
  $("#passkey-login").addEventListener("click", busy($("#passkey-login"), async () => {
    if (!window.PublicKeyCredential) throw new Error("This browser does not support passkeys. Try an updated browser on HTTPS.");
    const { error } = await supabase.auth.signInWithPasskey(); if (error) throw error; const p = await api("me"); if (p.setupPending) { $("#login-message").textContent = "Register a passkey to finish setup."; $("#register-passkey").hidden = false; return; } showWorkspace(p);
  }));
  $("#setup-form").addEventListener("submit", busy($("#setup-form button"), async () => {
    const f = new FormData($("#setup-form")); const result = await api("send-setup-code", { inviteCode:f.get("invite"), username:f.get("username"), displayName:f.get("displayName"), email:f.get("email") });
    setupChallenge = result.challengeId; $("#verify-form").hidden = false; message("#login-message", result.message);
  }));
  $("#verify-form").addEventListener("submit", busy($("#verify-form button"), async () => {
    const f = new FormData($("#verify-form")); const result = await api("complete-setup", { challengeId:setupChallenge, code:f.get("code") });
    const { error } = await supabase.auth.setSession({ access_token:result.session.access_token, refresh_token:result.session.refresh_token }); if (error) throw error;
    $("#verify-form").hidden = true; $("#register-passkey").hidden = false; message("#login-message", result.message);
  }));
  $("#recovery-form").addEventListener("submit", busy($("#recovery-form button"), async () => {
    const f=new FormData($("#recovery-form")), result=await api("complete-recovery",{username:f.get("username"),email:f.get("email"),code:f.get("code")});
    const {error}=await supabase.auth.setSession({access_token:result.session.access_token,refresh_token:result.session.refresh_token});if(error)throw error;
    $("#register-passkey").hidden=false;message("#login-message",result.message);
  }));
  $("#register-passkey").addEventListener("click", busy($("#register-passkey"), async () => {
    const { error } = await supabase.auth.registerPasskey(); if (error) throw error; await api("activate"); const p = await api("me"); showWorkspace(p);
  }));
  $("#bootstrap-form").addEventListener("submit", busy($("#bootstrap-form button"), async () => {
    const f = new FormData($("#bootstrap-form")), result = await api("bootstrap-admin", { bootstrapSecret:f.get("secret") });
    $("#bootstrap-result").innerHTML = `Copy this one-time invitation code now:<br><code>${esc(result.invitationCode)}</code><br>Expires ${new Date(result.expiresAt).toLocaleString()}.`; $("#setup-form [name=invite]").value = result.invitationCode; $("#bootstrap-form [name=secret]").value = "";
  }));
  $("#sign-out").addEventListener("click", async () => { await supabase.auth.signOut(); current = null; $("#workspace").hidden = true; $("#account").hidden = true; $("#login-panel").hidden = false; });

  const card = (title, body, wide=false) => `<section class="card${wide?" wide-card":""}"><h2>${title}</h2>${body}</section>`;
  const empty = text => `<div class="empty">${esc(text)}</div>`;
  const numberFormat = new Intl.NumberFormat("en-IN");
  const moneyFormat = new Intl.NumberFormat("en-IN", { style:"currency", currency:"INR", maximumFractionDigits:0 });
  const metricTile = (label, value, note) => `<section class="card kpi-card"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${esc(value)}</div><div class="kpi-note">${esc(note)}</div></section>`;
  const chartCard = (title, body, wide=false) => `<section class="card chart-card${wide?" wide-card":""}"><h2>${esc(title)}</h2>${body}</section>`;
  function lineChart(points, label) {
    const values=points.map(p=>Number(p.count)||0), max=Math.max(1,...values), width=760, height=250, left=42, right=18, top=18, bottom=36, plotW=width-left-right, plotH=height-top-bottom;
    const coords=values.map((v,i)=>[left+(values.length<2?plotW/2:i*plotW/(values.length-1)),top+plotH-(v/max)*plotH]);
    const line=coords.map(p=>p.join(",")).join(" "), area=`${left},${top+plotH} ${line} ${left+plotW},${top+plotH}`;
    const grid=[0,.5,1].map(f=>{const y=top+plotH*f, n=Math.round(max*(1-f));return `<line class="chart-grid-line" x1="${left}" y1="${y}" x2="${left+plotW}" y2="${y}"/><text class="chart-axis" x="4" y="${y+4}">${n}</text>`;}).join("");
    const first=points[0]?.date||"", last=points.at(-1)?.date||"";
    const svg=`<div class="chart-wrap"><svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>${grid}<polygon class="chart-area" points="${area}"/><polyline class="chart-line" points="${line}"/></svg></div><div class="chart-foot"><span>${esc(first)}</span><span>Last 30 days</span><span>${esc(last)}</span></div>`;
    return values.some(v=>v>0)?svg:empty("No sessions were created in the last 30 days.");
  }
  function statusBars(entries, total, format=value=>numberFormat.format(value)) {
    if(!total)return empty("No session data yet.");
    const max=Math.max(1,...entries.map(([,v])=>Number(v)||0));
    return `<div class="status-bars" role="list">${entries.map(([name,value])=>`<div class="status-bar-row" role="listitem"><div class="status-bar-heading"><span>${esc(name.replaceAll("_"," "))}</span><strong>${esc(format(value))}</strong></div><div class="bar-track"><span class="bar-fill" style="width:${Math.max(0,Math.min(100,(Number(value)||0)/max*100))}%"></span></div></div>`).join("")}</div>`;
  }
  function monthlyBars(entries, label="Gross value by month") {
    const max=Math.max(1,...entries.map(x=>x.value));
    const hasValue=entries.some(x=>x.value>0);
    return `${!hasValue?`<p class="small muted">No captured payment value has been recorded in this period; bars will appear when payments are captured.</p>`:""}<div class="month-chart" role="img" aria-label="${esc(label)}">${entries.map(x=>`<div class="month-column"><span class="month-value">${esc(moneyFormat.format(x.value))}</span><div class="month-track"><span style="height:${Math.max(3,x.value/max*100)}%"></span></div><span class="month-label">${esc(x.label)}</span></div>`).join("")}</div>`;
  }
  async function loadArea(area) {
    const root = $("#view"); root.innerHTML = `<div class="empty">Loading ${esc(area)} workspace…</div>`;
    try {
      if (area === "safety") return await safetyView(root);
      if (area === "finance") return await financeView(root);
      if (area === "metrics") return await metricsView(root);
      if (area === "admin") return await adminView(root);
    } catch (e) { root.innerHTML = empty(e.message || "This area could not be loaded."); }
  }
  async function safetyView(root) {
    const d = await api("safety-queue");
    const clear = d.clearance.length ? d.clearance.map(x => `<div class="row"><div><strong>${esc(x.displayName||"Mentor")}</strong><small>Grade ${esc(x.grade||"—")} · Guardian consent confirmed · School ID and fee receipt verified</small></div><div class="actions"><button class="approve" data-clear="${esc(x.mentorId)}" data-decision="approved">Approve clearance</button><button class="reject" data-clear="${esc(x.mentorId)}" data-decision="rejected">Reject</button></div></div>`).join("") : empty("No eligible mentors are waiting for clearance.");
    const reports = d.reports.length ? d.reports.map(x => `<div class="row"><div><strong>${esc(x.category||x.reason||"Safety report")} · ${esc(x.severity||"normal")}${x.is_auto_flagged?" · Auto-flagged":""}</strong><small>About ${esc(x.reportedName)} · From ${esc(x.reporterName)}</small><small>Status: ${esc(x.status)} · ${new Date(x.created_at).toLocaleString()}</small>${x.details?`<small>${esc(x.details)}</small>`:""}</div><div class="actions">${x.status==="reviewed"?"<span class=muted>Reviewed</span>":`<button data-report="${esc(x.id)}" data-action="warn">Warn</button><button data-report="${esc(x.id)}" data-action="suspend">Suspend 24h</button><button class="reject" data-report="${esc(x.id)}" data-action="ban">Ban</button><button class="approve" data-report="${esc(x.id)}" data-action="resolve">Resolve</button>`}</div></div>`).join("") : empty("No reports to review.");
    const ach = d.achievements.length ? d.achievements.map(x => `<div class="row"><div><strong>${esc(x.title)} · ${esc(x.mentorName)}</strong><small>${esc(x.category)}${x.issuer?` · ${esc(x.issuer)}`:""} · Submitted ${new Date(x.created_at).toLocaleDateString()}</small><small>${esc(x.public_summary)}</small>${x.evidenceUrl?`<a class="button" href="${esc(x.evidenceUrl)}" target="_blank" rel="noopener">Open private evidence</a>`:`<small class="muted">Evidence preview unavailable</small>`}</div><div class="actions"><button class="approve" data-ach="${esc(x.id)}" data-decision="approved">Approve</button><button class="reject" data-ach="${esc(x.id)}" data-decision="rejected">Reject</button></div></div>`).join("") : empty("No achievement submissions are waiting.");
    const applications=d.applications.length?d.applications.map(x=>`<div class="row application"><div><strong>${esc(x.name)} · Class ${esc(x.grade||"—")}</strong><small>Submitted ${new Date(x.submittedAt).toLocaleString()}</small><div class="actions">${x.files.map(f=>f.url?`<a class="button" href="${esc(f.url)}" target="_blank" rel="noopener">Open ${f.type==="school_id"?"school ID":"fee receipt"}</a>`:`<span class="muted">${esc(f.type)} preview unavailable</span>`).join("")||"No documents attached"}</div><label>Private reviewer note<input data-note="${esc(x.requestId)}" maxlength="500" placeholder="Optional"></label></div><div class="actions"><button class="approve" data-application="${esc(x.requestId)}" data-decision="verified">Verify</button><button class="reject" data-application="${esc(x.requestId)}" data-decision="rejected">Reject</button></div></div>`).join(""):empty("No mentor applications are waiting for review.");
    const guardians=d.guardian.length?d.guardian.map(x=>`<div class="row"><div><strong>${esc(x.displayName)}</strong><small>Consent: ${esc(x.status)}${x.confirmedAt?` · ${new Date(x.confirmedAt).toLocaleString()}`:""}</small></div></div>`).join(""):empty("No guardian consent records were found.");
    root.innerHTML = card("Mentor applications",applications,true)+card("Mentor clearance",clear,true)+card("Safety reports",reports,true)+card("Achievement reviews",ach,true)+card("Guardian consent status",`<p>Guardian email consent is recorded automatically through Meridian’s one-time email flow. This view shows status only; guardian contact details are not exposed.</p>${guardians}`,true);
    root.querySelectorAll("[data-clear]").forEach(b=>b.onclick=async()=>{if(!confirm(`Record ${b.dataset.decision} for this mentor?`))return;const note=prompt("Optional private reviewer note:")||"";b.disabled=true;try{await api("review-clearance",{mentorId:b.dataset.clear,decision:b.dataset.decision,note});await loadArea("safety");}catch(e){alert(e.message);b.disabled=false;}});
    root.querySelectorAll("[data-report]").forEach(b=>b.onclick=async()=>{const note=prompt(`Optional note for ${b.dataset.action}:`)||"";if(!confirm(`Record ${b.dataset.action} for this report?`))return;b.disabled=true;try{await api("resolve-report",{id:b.dataset.report,note,moderation:b.dataset.action});await loadArea("safety");}catch(e){alert(e.message);b.disabled=false;}});
    root.querySelectorAll("[data-ach]").forEach(b=>b.onclick=async()=>{if(!confirm(`Record ${b.dataset.decision} for this achievement?`))return;b.disabled=true;try{await api("review-achievement",{id:b.dataset.ach,decision:b.dataset.decision});await loadArea("safety");}catch(e){alert(e.message);b.disabled=false;}});
    root.querySelectorAll("[data-application]").forEach(b=>b.onclick=async()=>{const note=root.querySelector(`[data-note="${CSS.escape(b.dataset.application)}"]`)?.value||"";if(!confirm(`Record ${b.dataset.decision} for this mentor application?`))return;b.disabled=true;try{await api("review-mentor-application",{requestId:b.dataset.application,decision:b.dataset.decision,note});await loadArea("safety");}catch(e){alert(e.message);b.disabled=false;}});
  }
  async function financeView(root) {
    const d=await api("finance-ledger"), rows=d.rows||[];
    const captured=rows.filter(x=>x.payment_status==="captured"), refunded=rows.filter(x=>x.payment_status==="refunded"), refundPending=rows.filter(x=>x.payment_status==="refund_pending");
    const sum=(list,key)=>list.reduce((total,x)=>total+(Number(x[key])||0),0), grossCaptured=sum(captured,"gross_inr"), platformRevenue=sum(captured,"platform_fee_inr"), mentorShare=sum(captured,"mentor_amount_inr"), paid=sum(rows.filter(x=>x.payout_status==="paid"),"mentor_amount_inr"), awaiting=sum(rows.filter(x=>["captured","waiting_for_completion","payout_pending","payout_setup_required"].includes(x.payout_status)),"mentor_amount_inr"), refundedBookingValue=sum(refunded,"gross_inr");
    const payoutCounts=Object.entries(rows.reduce((out,x)=>{const key=x.payout_status||"unknown";out[key]=(out[key]||0)+1;return out;},{})).sort((a,b)=>b[1]-a[1]);
    const monthStart=new Date();monthStart.setUTCDate(1);monthStart.setUTCHours(0,0,0,0);monthStart.setUTCMonth(monthStart.getUTCMonth()-5);
    const months=Array.from({length:6},(_,i)=>{const date=new Date(monthStart);date.setUTCMonth(date.getUTCMonth()+i);return {key:date.toISOString().slice(0,7),label:date.toLocaleDateString("en-IN",{month:"short",timeZone:"UTC"}),revenue:0,gross:0};});
    const monthIndex=new Map(months.map((x,i)=>[x.key,i]));for(const row of captured){const i=monthIndex.get(String(row.starts_at||"").slice(0,7));if(i!==undefined){months[i].revenue+=Number(row.platform_fee_inr)||0;months[i].gross+=Number(row.gross_inr)||0;}}
    const revenueMonths=months.map(({key,label,revenue})=>({key,label,value:revenue})), grossMonths=months.map(({key,label,gross})=>({key,label,value:gross}));
    const refunds=rows.length?`<div class="finance-refund-summary"><div><span>Refunded bookings</span><strong>${numberFormat.format(refunded.length)}</strong><small>${moneyFormat.format(refundedBookingValue)} gross booking value</small></div><div><span>Refunds pending</span><strong>${numberFormat.format(refundPending.length)}</strong><small>Awaiting provider confirmation</small></div></div><p class="small muted">The current ledger records refund status, not the exact cash refund amount. “Gross booking value” is the original booking total, not a confirmed refund transfer.</p>`:empty("No refund records yet.");
    const settlements=rows.length?rows.map(x=>`<div class="row"><div><strong>${esc(x.mentor_name)} · ${esc(moneyFormat.format(Number(x.gross_inr)||0))}</strong><small>${x.starts_at?new Date(x.starts_at).toLocaleString():"Session date unavailable"} · ${esc(x.session_status)} · payment ${esc(x.payment_status)}</small></div><div><span class="badge">${esc(x.payout_status)}</span>${x.razorpay_transfer_id?`<small>${esc(x.razorpay_transfer_id)}</small>`:""}</div></div>`).join(""):empty("No settlement records yet. Revenue and payout charts will populate when captured payments are recorded.");
    root.innerHTML=`<div class="dashboard-heading"><div><span class="eyebrow">FINANCE OVERVIEW</span><h2>Revenue, payouts and refunds</h2><p>Meridian revenue is the platform fee on captured payments; booking volume and mentor earnings are shown separately.</p></div><span class="data-period">Latest ${rows.length} records</span></div><div class="kpi-grid finance-kpis">${metricTile("Meridian revenue",moneyFormat.format(platformRevenue),"Platform fees on captured payments")}${metricTile("Captured booking volume",moneyFormat.format(grossCaptured),"Payments captured")}${metricTile("Mentor share",moneyFormat.format(mentorShare),"Share on captured payments")}${metricTile("Paid to mentors",moneyFormat.format(paid),"Payouts marked paid")}${metricTile("Awaiting payout",moneyFormat.format(awaiting),"Captured mentor share not yet paid")}${metricTile("Refunds",numberFormat.format(refunded.length+refundPending.length),`${refunded.length} completed · ${refundPending.length} pending`)}</div><div class="chart-grid">${chartCard("Meridian revenue by month",monthlyBars(revenueMonths,"Meridian platform revenue by month"))}${chartCard("Captured booking volume by month",monthlyBars(grossMonths,"Captured gross booking value by month"))}${chartCard("Payout status",statusBars(payoutCounts,rows.length,v=>`${numberFormat.format(v)} record${v===1?"":"s"}`))}${chartCard("Refund status",refunds)}${chartCard("Recent settlements",settlements,true)}</div>`;
  }
  async function metricsView(root) {
    const d=await api("metrics"), statuses=Object.entries(d.sessionStatuses||{}), statusTotal=statuses.reduce((sum,[,n])=>sum+(Number(n)||0),0);
    root.innerHTML=`<div class="dashboard-heading"><div><span class="eyebrow">MERIDIAN PULSE</span><h2>Platform metrics</h2><p>A snapshot of sessions, community and safety activity.</p></div><span class="data-period">Live platform totals</span></div><div class="kpi-grid metrics-kpis">${metricTile("Sessions",numberFormat.format(d.sessionsTotal||0),`${numberFormat.format(d.sessionsLast30Days||0)} in the last 30 days`)}${metricTile("Learners",numberFormat.format(d.learnerAccounts||0),"Student accounts")}${metricTile("Mentors",numberFormat.format(d.mentorAccounts||0),"Mentor accounts")}${metricTile("Available mentors",numberFormat.format(d.availableMentors||0),"Currently available")}${metricTile("Open reports",numberFormat.format(d.openReports||0),"In the safety queue")}${metricTile("Sessions · 30 days",numberFormat.format(d.sessionsLast30Days||0),"Newly created")}</div><div class="chart-grid">${chartCard("Session activity",lineChart(d.dailySessions||[],"Sessions created each day over the last 30 days"))}${chartCard("Session outcomes",statusBars(statuses,statusTotal))}</div>`;
  }
  async function adminView(root) {
    const d=await api("admin-staff");
    const list=d.staff.length?d.staff.map(s=>`<div class="row staff-row"><div><strong>${esc(s.display_name)} <span class="muted">@${esc(s.username)}</span></strong><small>${esc(s.recovery_email)} · ${esc(s.status)} · ${s.roles.map(esc).join(", ")||"No roles"}</small></div><div class="actions">${["safety","finance","metrics","admin"].map(r=>`<button data-role-user="${esc(s.user_id)}" data-role="${r}" data-grant="${!s.roles.includes(r)}">${s.roles.includes(r)?"Remove ":"Grant "}${r}</button>`).join("")}<button data-status-user="${esc(s.user_id)}" data-status="${s.status==="active"?"suspended":"active"}">${s.status==="active"?"Suspend":"Reactivate"}</button><button data-recover-user="${esc(s.user_id)}">Start passkey recovery</button></div></div>`).join(""):empty("No staff accounts yet.");
    const activity=d.activity.length?d.activity.map(x=>`<div class="row"><div><strong>${esc(x.actor_username)} · ${esc(x.action)}</strong><small>${esc(x.target_type||"")}${x.target_id?` · ${esc(x.target_id)}`:""} · ${new Date(x.created_at).toLocaleString()}</small>${x.details&&Object.keys(x.details).length?`<small>${esc(JSON.stringify(x.details))}</small>`:""}</div></div>`).join(""):empty("No staff actions have been recorded yet.");
    root.innerHTML=card("Staff accounts",list,true)+card("Invite staff",`<p>Generate a single-use invitation. The code is shown once and expires after 48 hours.</p><form id="invite-form"><label>Staff role(s)<select name="roles" multiple size="4"><option value="safety">Safety reviewer</option><option value="finance">Finance</option><option value="metrics">Metrics</option><option value="admin">Admin</option></select></label><small class="muted">Hold Ctrl (Windows) or Command (Mac) to select multiple roles.</small><button class="button primary" type="submit">Create invitation</button><div class="message" id="invite-message"></div></form>`)+card("Recent staff activity",activity,true);
    $("#invite-form").onsubmit=async e=>{e.preventDefault();const roles=[...e.currentTarget.elements.roles.selectedOptions].map(x=>x.value);try{const r=await api("create-invite",{roles});$("#invite-message").innerHTML=`One-time code (copy now):<br><code>${esc(r.invitationCode)}</code>`;}catch(err){$("#invite-message").textContent=err.message;}};
    root.querySelectorAll("[data-role-user]").forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api("admin-set-staff-role",{userId:b.dataset.roleUser,role:b.dataset.role,grant:b.dataset.grant==="true"});await adminView(root);}catch(e){alert(e.message);b.disabled=false;}});
    root.querySelectorAll("[data-status-user]").forEach(b=>b.onclick=async()=>{if(!confirm(`${b.dataset.status} this staff account?`))return;b.disabled=true;try{await api("admin-set-staff-status",{userId:b.dataset.statusUser,status:b.dataset.status});await adminView(root);}catch(e){alert(e.message);b.disabled=false;}});
    root.querySelectorAll("[data-recover-user]").forEach(b=>b.onclick=async()=>{if(!confirm("Suspend this staff account and email a one-time passkey recovery code to its saved recovery address?"))return;b.disabled=true;try{const r=await api("admin-start-recovery",{userId:b.dataset.recoverUser});alert(r.message);await adminView(root);}catch(e){alert(e.message);b.disabled=false;}});
  }
})();
