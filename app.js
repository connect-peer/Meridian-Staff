(() => {
  const cfg = window.MERIDIAN_STAFF_CONFIG;
  // Keep Supabase sessions in memory only; each fresh page load asks staff to sign in again.
  const supabase = window.supabase.createClient(cfg.supabaseUrl, cfg.publishableKey, { auth: { experimental: { passkey: true }, persistSession: false } });
  const $ = (s) => document.querySelector(s), esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  let current = null, setupChallenge = null, pendingActionResolve = null;
  async function api(action, payload = {}) { const { data, error } = await supabase.functions.invoke(cfg.functionName, { body: { action, ...payload } }); if (error) { let message = error.message; try { message = (await error.context.json()).error || message; } catch {} throw new Error(message); } if (data?.error) throw new Error(data.error); return data || {}; }
  function message(id, text, bad = false) { const el = $(id); el.textContent = text; el.classList.toggle("error", bad); }
  function finishStaffAction(result) { if (!pendingActionResolve) return; const resolve = pendingActionResolve; pendingActionResolve = null; $("#staffActionDialog").close(); resolve(result); }
  function askStaffAction(options) {
    const dialog=$("#staffActionDialog"), noteWrap=$("#staffActionNoteWrap"), confirmButton=$("#staffActionConfirm");
    $("#staffActionTitle").textContent=options.title||"Confirm action";
    $("#staffActionMessage").textContent=options.message||"Continue with this action?";
    $("#staffActionNoteLabel").textContent=options.noteLabel||"Private reviewer note (optional)";
    $("#staffActionNote").value=options.noteValue||"";
    noteWrap.hidden=!options.noteLabel;
    confirmButton.textContent=options.confirmLabel||"Confirm";
    confirmButton.className=options.danger?"button reject":"button primary";
    return new Promise(resolve=>{pendingActionResolve=resolve;dialog.showModal();confirmButton.focus();});
  }
  function showStaffNotice(root,text,isError=false) {
    root.querySelector(".staff-notice")?.remove();
    const notice=document.createElement("div");notice.className=`staff-notice${isError?" is-error":""}`;notice.setAttribute("role",isError?"alert":"status");notice.textContent=text;root.prepend(notice);
  }
  $("#staffActionForm").addEventListener("submit",event=>{event.preventDefault();finishStaffAction({note:$("#staffActionNote").value.trim()});});
  $("#staffActionCancel").addEventListener("click",()=>finishStaffAction(null));
  $("#staffActionDialog").addEventListener("cancel",event=>{event.preventDefault();finishStaffAction(null);});
  $("#staffActionDialog").addEventListener("click",event=>{if(event.target===$("#staffActionDialog"))finishStaffAction(null);});
  function busy(button, run) { return async event => { event?.preventDefault?.(); button.disabled = true; try { await run(event); } catch (e) { message("#login-message", e.message || "Something went wrong.", true); } finally { button.disabled = false; } }; }
  function showWorkspace(profile) {
    current = profile; $("#login-panel").hidden = true; $("#workspace").hidden = false; $("#account").hidden = false; $("#staff-name").textContent = profile.displayName;
    const entries = [["safety","Safety"],["finance","Finance"],["metrics","Metrics"],["admin","Admin"]].filter(([r]) => profile.roles.includes(r));
    $("#nav").innerHTML = entries.map(([r,label],i) => `<button data-area="${r}" aria-current="${i===0}">${label}</button>`).join("");
    $("#nav").hidden = entries.length === 0;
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
  $("#email-signin-start").addEventListener("submit", async event => {
    event.preventDefault(); const form=event.currentTarget, button=form.querySelector("button[type=submit]"), fields=new FormData(form), status=$("#email-signin-message");
    button.disabled=true; status.textContent="Requesting a one-time sign-in code…";
    try {
      const username=String(fields.get("username")||"").trim(), email=String(fields.get("email")||"").trim();
      const result=await api("send-staff-email-signin-code",{username,email});
      $("#email-signin-verify [name=username]").value=username; $("#email-signin-verify [name=email]").value=email; $("#email-signin-verify").hidden=false;
      status.textContent=result.message||"If those details match an active staff account, a one-time code was sent."; status.classList.remove("error");
    } catch(error) { status.textContent=error.message||"Meridian could not send a sign-in code."; status.classList.add("error"); }
    finally { button.disabled=false; }
  });
  $("#email-signin-verify").addEventListener("submit", async event => {
    event.preventDefault(); const form=event.currentTarget, button=form.querySelector("button[type=submit]"), fields=new FormData(form), status=$("#email-signin-message");
    button.disabled=true; status.textContent="Checking your code…";
    try {
      const result=await api("complete-staff-email-signin",{username:fields.get("username"),email:fields.get("email"),code:fields.get("code")});
      const {error}=await supabase.auth.setSession({access_token:result.session.access_token,refresh_token:result.session.refresh_token});if(error)throw error;
      const profile=await api("me"); if(profile.setupPending)throw new Error("Finish staff setup before signing in."); showWorkspace(profile);
    } catch(error) { status.textContent=error.message||"That code could not be used. Request a new one and try again."; status.classList.add("error"); }
    finally { button.disabled=false; }
  });
  $("#verify-form").addEventListener("submit", busy($("#verify-form button"), async () => {
    const f = new FormData($("#verify-form")); const result = await api("complete-setup", { challengeId:setupChallenge, code:f.get("code") });
    const { error } = await supabase.auth.setSession({ access_token:result.session.access_token, refresh_token:result.session.refresh_token }); if (error) throw error;
    $("#verify-form").hidden = true; $("#register-passkey").hidden = false; message("#login-message", result.message);
  }));
  $("#register-passkey").addEventListener("click", busy($("#register-passkey"), async () => {
    const { error } = await supabase.auth.registerPasskey(); if (error) throw error; await api("activate"); const p = await api("me"); showWorkspace(p);
  }));
  $("#bootstrap-form").addEventListener("submit", busy($("#bootstrap-form button"), async () => {
    const f = new FormData($("#bootstrap-form")), result = await api("bootstrap-admin", { bootstrapSecret:f.get("secret") });
    $("#bootstrap-result").innerHTML = `Copy this one-time invitation code now:<br><code>${esc(result.invitationCode)}</code><br>Expires ${new Date(result.expiresAt).toLocaleString()}.`; $("#setup-form [name=invite]").value = result.invitationCode; $("#bootstrap-form [name=secret]").value = "";
  }));
  $("#sign-out").addEventListener("click", async () => { await supabase.auth.signOut(); current = null; $("#workspace").hidden = true; $("#account").hidden = true; $("#nav").hidden = true; $("#login-panel").hidden = false; });
  async function refreshPasskeyList() {
    const list = $("#passkey-list"), status = $("#passkey-message"); list.innerHTML = '<div class="empty">Loading your passkeys…</div>'; status.textContent = "";
    try {
      const { data, error } = await supabase.auth.passkey.list(); if (error) throw error;
      const passkeys = Array.isArray(data) ? data : [];
      list.innerHTML = passkeys.length ? passkeys.map((key,index) => `<div class="passkey-row"><div><strong>${esc(key.friendly_name || `Passkey ${index+1}`)}</strong><small>Added ${key.created_at ? new Date(key.created_at).toLocaleString() : "date unavailable"}${key.last_used_at ? ` · Last used ${new Date(key.last_used_at).toLocaleString()}` : ""}</small></div><div class="actions"><button type="button" data-rename-passkey="${esc(key.id)}" data-passkey-name="${esc(key.friendly_name || `Passkey ${index+1}`)}">Rename</button><button type="button" class="reject" data-remove-passkey="${esc(key.id)}" data-passkey-name="${esc(key.friendly_name || `Passkey ${index+1}`)}" ${passkeys.length<2?"disabled title=\"Keep at least one passkey on your account\"":""}>Remove</button></div></div>`).join("") : empty("No passkeys are registered to this account.");
      list.querySelectorAll("[data-rename-passkey]").forEach(button => button.onclick = async () => {
        const name = await askStaffAction({title:"Name this passkey",message:`Give “${button.dataset.passkeyName}” a label you’ll recognize, such as “Phone” or “Laptop”.`,confirmLabel:"Save name",noteLabel:"Passkey name (required)",noteValue:button.dataset.passkeyName});
        if (!name?.note) return;
        try { const { error } = await supabase.auth.passkey.update({passkeyId:button.dataset.renamePasskey,friendlyName:name.note.slice(0,120)}); if(error)throw error; await refreshPasskeyList(); }
        catch(error){status.textContent=error.message||"Could not rename this passkey.";}
      });
      list.querySelectorAll("[data-remove-passkey]").forEach(button => button.onclick = async () => {
        const confirmation = await askStaffAction({title:"Remove this passkey?",message:`Remove “${button.dataset.passkeyName}” from your staff account? You will no longer be able to sign in with it.`,confirmLabel:"Remove passkey",danger:true});
        if(!confirmation)return;
        try { const {error}=await supabase.auth.passkey.delete({passkeyId:button.dataset.removePasskey});if(error)throw error;await refreshPasskeyList(); }
        catch(error){status.textContent=error.message||"Could not remove this passkey.";}
      });
    } catch(error) { list.innerHTML=empty(error.message||"Could not load passkeys."); }
  }
  $("#manage-passkeys").addEventListener("click", async () => { $("#passkeyDialog").showModal(); await refreshPasskeyList(); });
  $("#close-passkey-dialog").addEventListener("click", () => $("#passkeyDialog").close());
  $("#passkeyDialog").addEventListener("click", event => { if(event.target===$("#passkeyDialog"))$("#passkeyDialog").close(); });
  $("#add-passkey-here").addEventListener("click", async () => {
    const button=$("#add-passkey-here"),status=$("#passkey-message");button.disabled=true;status.textContent="Follow your browser’s prompt to save a passkey on this device…";
    try { const {error}=await supabase.auth.registerPasskey();if(error)throw error;await refreshPasskeyList();status.textContent="Passkey added. Keep your other passkeys until you have confirmed this one works."; }
    catch(error){status.textContent=error.message||"Could not register a passkey on this device.";}
    finally{button.disabled=false;}
  });

  const card = (title, body, wide=false) => `<section class="card${wide?" wide-card":""}"><h2>${title}</h2>${body}</section>`;
  const empty = text => `<div class="empty">${esc(text)}</div>`;
  const numberFormat = new Intl.NumberFormat("en-IN");
  const moneyFormat = new Intl.NumberFormat("en-IN", { style:"currency", currency:"INR", maximumFractionDigits:0 });
  const staffAreaHeader=(section,title,description,access,stats=[])=>`<header class="staff-console"><div class="staff-console-top"><span class="console-mark" aria-hidden="true">M</span><span class="eyebrow">RESTRICTED · STAFF OPERATIONS</span><span class="audit-indicator"><i></i> ACTIONS AUDIT LOGGED</span></div><div class="staff-console-title"><div><span class="console-section-label">${esc(section)}</span><h2>${esc(title)}</h2><p>${esc(description)}</p></div><span class="console-access">${esc(access)}</span></div>${stats.length?`<div class="staff-console-stats">${stats.map(([label,value,note])=>`<div class="staff-console-stat"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></div>`).join("")}</div>`:""}</header>`;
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
    let feed = { items: [], error: "" };
    try { feed = await api("safety-content-feed"); } catch (e) { feed.error = e.message || "Community content could not be loaded."; }
    const clear = d.clearance.length ? d.clearance.map(x => `<div class="row"><div><strong>${esc(x.displayName||"Mentor")}</strong><small>Grade ${esc(x.grade||"—")} · Guardian consent confirmed · School ID and fee receipt verified</small></div><div class="actions"><button class="approve" data-clear="${esc(x.mentorId)}" data-decision="approved">Approve clearance</button><button class="reject" data-clear="${esc(x.mentorId)}" data-decision="rejected">Reject</button></div></div>`).join("") : empty("No eligible mentors are waiting for clearance.");
    const guardianRows=d.guardianConsent||[];
    const guardianConsent=guardianRows.length?`<p>Use this only after a Safety reviewer has directly verified the parent or guardian’s explicit approval. This records the decision for Meridian; it does not contact the guardian. The reviewer and verification reference are saved in the audit trail.</p>`+guardianRows.map(x=>`<div class="row guardian-consent-row"><div><strong>${esc(x.displayName||"Meridian member")}</strong><small>${esc(x.memberType)}${x.grade?` · Class ${esc(x.grade)}`:""} · ${x.hasGuardianDetails?"Guardian details are on file":"Guardian details are missing"}</small></div><div class="guardian-consent-actions"><label>How was approval verified?<select data-guardian-method="${esc(x.userId)}" ${x.hasGuardianDetails?"":"disabled"}>${x.contactType==="phone"?'<option value="phone_call">Call to guardian contact on file</option>':x.contactType==="email"?'<option value="email_reply">Reply to guardian email on file</option>':'<option value="in_person">In-person confirmation</option>'}${x.contactType==="other"?"":'<option value="in_person">In-person confirmation</option>'}<option value="other_documented">Other documented confirmation</option></select></label><button class="approve" type="button" data-guardian-confirm="${esc(x.userId)}" ${x.hasGuardianDetails?"":"disabled"}>Record confirmed consent</button></div>${x.hasGuardianDetails?'<small class="muted guardian-consent-hint">Next, enter a non-sensitive verification or support-case reference. Do not include guardian contact details.</small>':'<small class="muted guardian-consent-hint">Ask the account holder to add guardian details before recording consent.</small>'}</div>`).join(""):empty("No learners or mentors are waiting for guardian confirmation.");
    const openReports = d.reports.filter(x => x.status !== "reviewed");
    const reports = openReports.length ? openReports.map(x => `<div class="row${x.reporterId&&x.reportedUserId?" safety-report-row":""}" ${x.reporterId&&x.reportedUserId?"data-chat-review-panel":""}><div><strong>${esc(x.category||x.reason||"Safety report")} · ${esc(x.severity||"normal")}${x.is_auto_flagged?" · Auto-flagged":""}</strong><small>About ${esc(x.reportedName)} · From ${esc(x.reporterName)}</small><small>Status: ${esc(x.status)} · ${new Date(x.created_at).toLocaleString()}</small>${x.details?`<small>${esc(x.details)}</small>`:""}</div><div class="actions">${x.reporterId&&x.reportedUserId?`<button type="button" data-review-chat data-trigger-type="report" data-trigger-id="${esc(x.id)}" data-member-id="${esc(x.reporterId)}" data-counterpart-id="${esc(x.reportedUserId)}" data-evidence-key="${esc(x.id)}">Review related chat</button>`:""}<button data-report="${esc(x.id)}" data-action="warn">Warn</button><button data-report="${esc(x.id)}" data-action="suspend">Suspend 24h</button><button data-report="${esc(x.id)}" data-action="block">Block until reviewed</button><button class="reject" data-report="${esc(x.id)}" data-action="ban">Ban</button><button class="approve" data-report="${esc(x.id)}" data-action="resolve">Resolve</button></div>${x.reporterId&&x.reportedUserId?`<div class="safety-chat-evidence" data-chat-evidence-for="${esc(x.id)}"></div>`:""}</div>`).join("") : empty("No open reports. Completed reports are kept in Meridian’s records.");
    const ach = d.achievements.length ? d.achievements.map(x => `<div class="row"><div><strong>${esc(x.title)} · ${esc(x.mentorName)}</strong><small>${esc(x.category)}${x.issuer?` · ${esc(x.issuer)}`:""} · Submitted ${new Date(x.created_at).toLocaleDateString()}</small><small>${esc(x.public_summary)}</small>${x.evidenceUrl?`<a class="button" href="${esc(x.evidenceUrl)}" target="_blank" rel="noopener">Open private evidence</a>`:`<small class="muted">Evidence preview unavailable</small>`}</div><div class="actions"><button class="approve" data-ach="${esc(x.id)}" data-decision="approved">Approve</button><button class="reject" data-ach="${esc(x.id)}" data-decision="rejected">Reject</button></div></div>`).join("") : empty("No achievement submissions are waiting.");
    const applications=d.applications.length?d.applications.map(x=>`<div class="row application"><div><strong>${esc(x.name)} · Class ${esc(x.grade||"—")}</strong><small>Submitted ${new Date(x.submittedAt).toLocaleString()}</small><div class="actions">${x.files.map(f=>f.url?`<a class="button" href="${esc(f.url)}" target="_blank" rel="noopener">Open ${f.type==="school_id"?"school ID":"fee receipt"}</a>`:`<span class="muted">${esc(f.type)} preview unavailable</span>`).join("")||"No documents attached"}</div><label>Message to mentor<input data-note="${esc(x.requestId)}" maxlength="500" placeholder="Required when rejecting; explain what to fix"></label></div><div class="actions"><button class="approve" data-application="${esc(x.requestId)}" data-decision="verified">Verify</button><button class="reject" data-application="${esc(x.requestId)}" data-decision="rejected">Reject</button></div></div>`).join(""):empty("No mentor applications are waiting for review.");
    const peopleSearch=`<p>Search by name or username. Private guardian and verification details are not shown here.</p><form id="safetyPeopleSearch" class="safety-search-form"><label>Person<input name="query" maxlength="60" autocomplete="off" placeholder="Name or username"></label><button class="button primary" type="submit">Search</button></form><div id="safetyPeopleResults" class="safety-results">Search to find a Meridian account.</div>`;
    const contentItems=feed.items||[];
    const contentFeed=feed.error?`<div class="empty">${esc(feed.error)} Run the latest Safety moderation SQL migration if this feature has not been enabled yet.</div>`:contentItems.length?`<div class="moderation-feed-tools"><label>Show<select id="safetyContentType"><option value="all">Posts and doubts</option><option value="post">Posts only</option><option value="doubt">Doubts only</option></select></label><label>Filter visible content<input id="safetyContentSearch" type="search" placeholder="Search text or author"></label></div><div class="moderation-feed-list" id="safetyContentList">${contentItems.map(x=>`<article class="moderation-item" data-content-type="${esc(x.type)}" data-search="${esc([x.author,x.username,x.subject,x.text].filter(Boolean).join(" ").toLowerCase())}"><div class="moderation-item-head"><span class="badge">${x.type==="post"?"Community post":"Doubt"}</span><strong>${esc(x.author)}</strong>${x.username?`<small>@${esc(x.username)}</small>`:""}<time>${new Date(x.createdAt).toLocaleString("en-IN")}</time></div>${x.subject?`<strong class="moderation-subject">${esc(x.subject)}</strong>`:""}<p class="moderation-content-text">${esc(x.text||"")}</p>${x.mediaUrl?(x.mediaType==="video"?`<video class="moderation-media" src="${esc(x.mediaUrl)}" controls preload="metadata"></video>`:`<img class="moderation-media" src="${esc(x.mediaUrl)}" alt="Post attachment">`):""}<div class="actions"><button class="reject" data-remove-content="${esc(x.id)}" data-content-kind="${esc(x.type)}">Remove ${x.type==="post"?"post":"doubt"}</button></div></article>`).join("")}</div>`:empty("No recent posts or doubts to review.");
    root.innerHTML = card("Find people",peopleSearch,true)+card("Community posts and doubts",contentFeed,true)+card("Mentor applications",applications,true)+card("Guardian consent",guardianConsent,true)+card("Mentor clearance",clear,true)+card("Safety reports",reports,true)+card("Achievement reviews",ach,true);
    const queueStats=[ ["Mentor applications",d.applications.length], ["Guardian confirmations",guardianRows.length], ["Mentor clearance",d.clearance.length], ["Open reports",d.reports.filter(x=>x.status!=="reviewed").length], ["Achievement reviews",d.achievements.length] ];
    root.insertAdjacentHTML("afterbegin",staffAreaHeader("TRUST & SAFETY / REVIEW DESK","Safety operations","Private review workspace. Guardian contact details remain hidden.","Safety reviewer access",queueStats.map(([label,count])=>[label,numberFormat.format(count),"awaiting review"])));
    bindChatReview(root);
    const safetyTabs=[
      ["safety-reports","Reports",d.reports.filter(x=>x.status!=="reviewed").length],
      ["find-people","People",null],
      ["community-posts-and-doubts","Posts & doubts",contentItems.length],
      ["mentor-applications","Applications",d.applications.length],
      ["guardian-consent","Guardian consent",guardianRows.length],
      ["mentor-clearance","Clearance",d.clearance.length],
      ["achievement-reviews","Achievements",d.achievements.length],
    ];
    const tabNav=document.createElement("nav");tabNav.className="safety-subnav";tabNav.setAttribute("role","tablist");tabNav.setAttribute("aria-label","Safety review sections");
    tabNav.innerHTML=safetyTabs.map(([key,label,count],index)=>`<button type="button" role="tab" id="safety-tab-${key}" aria-controls="safety-panel-${key}" aria-selected="${index===0}" tabindex="${index===0?0:-1}" data-safety-tab="${key}">${esc(label)}${count===null?"":`<span>${numberFormat.format(count)}</span>`}</button>`).join("");
    root.querySelector(".staff-console").insertAdjacentElement("afterend",tabNav);
    root.querySelectorAll(".card").forEach(panel=>{const heading=panel.querySelector("h2");if(!heading)return;const key=heading.textContent.toLowerCase().replace(/\s+/g,"-");panel.id=`safety-panel-${key}`;panel.dataset.safetyPanel=key;panel.setAttribute("role","tabpanel");panel.setAttribute("aria-labelledby",`safety-tab-${key}`);panel.hidden=key!=="safety-reports";});
    const safetyTabButtons=[...tabNav.querySelectorAll("[data-safety-tab]")];
    function selectSafetyTab(key,focus=false){safetyTabButtons.forEach(button=>{const selected=button.dataset.safetyTab===key;button.setAttribute("aria-selected",String(selected));button.tabIndex=selected?0:-1;if(selected&&focus)button.focus();});root.querySelectorAll("[data-safety-panel]").forEach(panel=>{panel.hidden=panel.dataset.safetyPanel!==key;});}
    safetyTabButtons.forEach((button,index)=>{button.addEventListener("click",()=>selectSafetyTab(button.dataset.safetyTab));button.addEventListener("keydown",event=>{let next=index;if(event.key==="ArrowRight")next=(index+1)%safetyTabButtons.length;else if(event.key==="ArrowLeft")next=(index+safetyTabButtons.length-1)%safetyTabButtons.length;else if(event.key==="Home")next=0;else if(event.key==="End")next=safetyTabButtons.length-1;else return;event.preventDefault();selectSafetyTab(safetyTabButtons[next].dataset.safetyTab,true);});});
    root.querySelectorAll("[data-guardian-confirm]").forEach(button=>button.onclick=async()=>{
      const userId=button.dataset.guardianConfirm,method=root.querySelector(`[data-guardian-method="${CSS.escape(userId)}"]`)?.value||"",confirmation=await askStaffAction({title:"Record guardian consent",message:"Only continue after you have directly verified that this learner’s or mentor’s parent or guardian explicitly approved. This records consent for Meridian; it does not contact the guardian. Add a non-sensitive verification or support-case reference for the audit trail.",confirmLabel:"Record verified consent",noteLabel:"Verification reference (required; no contact details)"});
      if(!confirmation)return;
      if(confirmation.note.trim().length<5){showStaffNotice(root,"Add a short verification reference before recording consent.",true);return;}
      button.disabled=true;
      try{await api("safety-confirm-guardian-consent",{userId,method,note:confirmation.note,guardianApproved:true});await loadArea("safety");showStaffNotice(root,"Guardian consent confirmation was recorded and audited.");}
      catch(error){showStaffNotice(root,error.message,true);button.disabled=false;}
    });
    const searchForm=root.querySelector("#safetyPeopleSearch");
    if(searchForm)searchForm.onsubmit=async e=>{
      e.preventDefault();const query=new FormData(searchForm).get("query"),result=root.querySelector("#safetyPeopleResults");
      result.innerHTML='<div class="empty">Searching people…</div>';
      try {
        const data=await api("safety-search-people",{query});
        result.innerHTML=data.people.length?data.people.map(p=>{
          const status=p.accountStatus==="suspended"?(p.suspendedUntil?`Suspended until ${new Date(p.suspendedUntil).toLocaleString()}`:"Blocked until Safety lifts it"):p.accountStatus==="banned"?"Banned":p.accountStatus==="warned"?"Warned":"Good standing",canRestore=p.accountStatus!=="good_standing";
          return `<div class="row safety-person-row"><div><strong>${esc(p.displayName||"Meridian member")} ${p.username?`<span class="muted">@${esc(p.username)}</span>`:""}</strong><small>${esc(p.role||"Member")} · ${esc(status)}</small>${p.restrictionReason?`<small>Recorded reason: ${esc(p.restrictionReason)}</small>`:""}</div><div class="actions"><button type="button" data-member-file="${esc(p.userId)}">View member profile</button>${canRestore?`<button data-person-action="restore" data-person="${esc(p.userId)}">Restore access</button>`:`<button data-person-action="warn" data-person="${esc(p.userId)}">Warn</button><button data-person-action="suspend" data-person="${esc(p.userId)}">Suspend 24h</button><button data-person-action="block" data-person="${esc(p.userId)}">Block until reviewed</button><button class="reject" data-person-action="ban" data-person="${esc(p.userId)}">Ban</button>`}</div><div class="member-file-panel" data-member-file-panel="${esc(p.userId)}" hidden></div></div>`;
        }).join(""):empty("No Meridian members matched that search.");
        bindPersonActions();bindMemberFiles();
      } catch(err) { result.innerHTML=empty(err.message); }
    };
    function bindPersonActions(){root.querySelectorAll("[data-person-action]").forEach(button=>button.onclick=async()=>{const action=button.dataset.personAction,labels={warn:"Warn",suspend:"Suspend for 24 hours",block:"Block until Safety lifts it",ban:"Ban this account",restore:"Restore access"},confirmation=await askStaffAction({title:`${labels[action]}?`,message:action==="block"?"This prevents sign-in until a Safety reviewer restores access.":action==="ban"?"This applies a permanent ban with no automatic expiry.":action==="suspend"?"This prevents sign-in and community actions for 24 hours.":action==="restore"?"This clears the restriction and restores sign-in access.":"Record a safety warning for this member.",confirmLabel:labels[action],danger:["suspend","block","ban"].includes(action),noteLabel:"Reason (required)"});if(!confirmation)return;if(confirmation.note.trim().length<5){showStaffNotice(root,"Add a short reason before saving this action.",true);return;}button.disabled=true;try{await api("safety-account-action",{userId:button.dataset.person,moderation:action,note:confirmation.note});const form=root.querySelector("#safetyPeopleSearch");if(form)form.requestSubmit();}catch(err){showStaffNotice(root,err.message,true);button.disabled=false;}});}
    bindPersonActions();
    function bindMemberFiles(){
      root.querySelectorAll("[data-member-file]").forEach(button=>button.onclick=async()=>{
        const id=button.dataset.memberFile,panel=root.querySelector(`[data-member-file-panel="${CSS.escape(id)}"]`);
        if(!panel)return;
        if(!panel.hidden){panel.hidden=true;return;}
        button.disabled=true;panel.hidden=false;panel.innerHTML='<div class="empty">Loading member profile and Safety history…</div>';
        try {
          const data=await api("safety-member-file",{userId:id}),p=data.profile||{},m=data.mentorProfile||{},r=data.restriction||{},events=data.events||[];
          const profileRows=[["Account",p.role||"Member"],["Class",p.grade?`Class ${p.grade}`:"Not listed"],["Headline",m.headline],["Guidance areas",Array.isArray(m.subjects)?m.subjects.join(", "):""],["Strongest areas",Array.isArray(m.guidance_strengths)?m.guidance_strengths.join(", "):""],["Goals",Array.isArray(m.guidance_goals)?m.guidance_goals.join(", "):""],["Exams",Array.isArray(m.guidance_exams)?m.guidance_exams.join(", "):""],["Languages",Array.isArray(m.guidance_languages)?m.guidance_languages.join(", "):""],["Board",m.board],["Study style",m.study_style],["Best guidance for",m.advises_best],["When another mentor may fit better",m.advises_not],["Lessons learned",m.lessons_learned]].filter(([,value])=>value);
          const eventHtml=events.length?events.map(x=>{
            const title=x.type==="report"?"Report · "+esc(x.category||x.reason||"Safety report"):"Block · "+esc(x.direction);
            const counterpart=esc(x.counterpartName||"No other member linked")+(x.counterpartUsername?" · @"+esc(x.counterpartUsername):"");
            const reviewButton=x.counterpartId?'<button type="button" data-review-chat data-trigger-type="'+esc(x.type)+'" data-trigger-id="'+esc(x.id)+'" data-member-id="'+esc(x.memberId)+'" data-counterpart-id="'+esc(x.counterpartId)+'" data-evidence-key="'+esc(x.id)+'">Review related chat</button>':'<span class="muted">No member pair linked</span>';
            return '<article class="safety-member-event" data-chat-review-panel><div><strong>'+title+'</strong><small>'+counterpart+' · '+esc(x.status||"")+'</small><small>'+new Date(x.createdAt).toLocaleString("en-IN")+'</small>'+(x.details?'<p>'+esc(x.details)+'</p>':"")+'</div>'+reviewButton+'<div class="safety-chat-evidence" data-chat-evidence-for="'+esc(x.id)+'"></div></article>';
          }).join(""):empty("No reports or blocks are recorded for this member.");
          const publicDetails=profileRows.length?"<dl>"+profileRows.map(([label,value])=>"<div><dt>"+esc(label)+"</dt><dd>"+esc(value)+"</dd></div>").join("")+"</dl>":'<p class="muted">No additional public mentor profile details.</p>';
          const memberClass=p.grade?"Class "+esc(p.grade):"Class not listed";
          const standing="Account standing: "+esc(r.account_status||"Good standing")+(r.suspended_until?" · Until "+new Date(r.suspended_until).toLocaleString("en-IN"):"")+(r.reason?" · "+esc(r.reason):"");
          panel.innerHTML='<section class="safety-member-profile"><h3>'+esc(p.display_name||p.username||"Meridian member")+'</h3><p class="muted">@'+esc(p.username||"—")+' · '+esc(p.role||"Member")+' · '+memberClass+'</p>'+publicDetails+'<p class="muted">'+standing+'</p></section><section class="safety-member-history"><h3>Reports and blocks</h3><p class="small muted">Chat access is limited to sessions with a person involved in one of these records. Every chat review requires a reason and is audited.</p>'+eventHtml+'</section>';
          bindChatReview(panel);
        } catch(err) { panel.innerHTML=`<div class="empty">${esc(err.message||"Could not load this member file.")}</div>`; }
        finally {button.disabled=false;}
      });
    }
    function bindChatReview(panel){
      panel.querySelectorAll("[data-review-chat]").forEach(button=>button.onclick=async()=>{
        const confirmation=await askStaffAction({title:"Review private session chat",message:"This opens messages only for a member pair with a Meridian report or block. Access is recorded in the Safety audit trail.",confirmLabel:"Open chat evidence",noteLabel:"Reason for viewing chat (required)"});
        if(!confirmation)return;
        if(confirmation.note.trim().length<5){showStaffNotice(root,"Add a short reason before opening chat evidence.",true);return;}
        button.disabled=true;
        try {
          const evidencePanel=button.closest("[data-chat-review-panel]")||panel,evidenceKey=button.dataset.evidenceKey||button.dataset.memberId,data=await api("safety-review-chat",{memberId:button.dataset.memberId,counterpartId:button.dataset.counterpartId,triggerType:button.dataset.triggerType,triggerId:button.dataset.triggerId,note:confirmation.note}),target=evidencePanel.querySelector(`[data-chat-evidence-for="${CSS.escape(evidenceKey)}"]`);
          if(!target)throw new Error("The chat evidence panel could not be found. Refresh the Safety workspace and try again.");
          const sessions=data.sessions||[],messages=data.messages||[];
          const chatItems=messages.map(x=>'<article class="safety-chat-message"><div><strong>'+esc(x.senderName)+'</strong><span>Session '+(x.sessionStartsAt?new Date(x.sessionStartsAt).toLocaleString("en-IN"):"date unavailable")+'</span><time>'+new Date(x.createdAt).toLocaleString("en-IN")+'</time></div>'+(x.content?'<p>'+esc(x.content)+'</p>':"")+(x.attachmentUrl?'<a href="'+esc(x.attachmentUrl)+'" target="_blank" rel="noopener">Open '+esc(x.attachmentName||"attachment")+' (expires in 5 minutes)</a>':"")+"</article>").join("");
          const chatSummary=sessions.length+" related session"+(sessions.length===1?"":"s")+" · "+messages.length+" message"+(messages.length===1?"":"s")+(data.limited?" · Showing the latest 200 messages":"");
          target.innerHTML='<section class="safety-chat-review"><h3>Related Bearings chat</h3><p class="small muted">'+chatSummary+'</p>'+(sessions.length?"":empty("No Bearings sessions exist between these members."))+(messages.length?chatItems:sessions.length?empty("No messages were recorded in these sessions."):"")+"</section>";
        } catch(err) { showStaffNotice(root,err.message,true); }
        finally {button.disabled=false;}
      });
    }
    const contentType=root.querySelector("#safetyContentType"),contentSearch=root.querySelector("#safetyContentSearch"),contentRows=[...root.querySelectorAll("[data-content-type]")];
    function filterSafetyContent(){const type=contentType?.value||"all",term=(contentSearch?.value||"").trim().toLowerCase();contentRows.forEach(row=>{row.hidden=(type!=="all"&&row.dataset.contentType!==type)||!!term&&!row.dataset.search.includes(term);});}
    contentType?.addEventListener("change",filterSafetyContent);contentSearch?.addEventListener("input",filterSafetyContent);
    root.querySelectorAll("[data-remove-content]").forEach(button=>button.onclick=async()=>{const kind=button.dataset.contentKind,confirmation=await askStaffAction({title:`Remove this ${kind}?`,message:"This removes it from Meridian and deletes any attached feed media. Removal is recorded in the Safety audit trail.",confirmLabel:`Remove ${kind}`,danger:true,noteLabel:"Reason for removal (required)"});if(!confirmation)return;if(confirmation.note.trim().length<5){showStaffNotice(root,"Add a short reason before removing content.",true);return;}button.disabled=true;try{const result=await api("safety-remove-content",{id:button.dataset.removeContent,type:kind,note:confirmation.note});await loadArea("safety");if(!result.mediaRemoved)showStaffNotice(root,"The post was removed, but its uploaded media needs cleanup in Supabase Storage.",true);}catch(err){showStaffNotice(root,err.message,true);button.disabled=false;}});
    root.querySelectorAll("[data-clear]").forEach(b=>b.onclick=async()=>{const decision=b.dataset.decision,confirmation=await askStaffAction({title:"Review mentor clearance",message:`Record ${decision} for this mentor?`,confirmLabel:decision==="approved"?"Approve clearance":"Reject clearance",danger:decision!=="approved",noteLabel:"Private reviewer note (optional)"});if(!confirmation)return;b.disabled=true;try{await api("review-clearance",{mentorId:b.dataset.clear,decision,note:confirmation.note});await loadArea("safety");}catch(e){showStaffNotice(root,e.message,true);b.disabled=false;}});
    root.querySelectorAll("[data-report]").forEach(b=>b.onclick=async()=>{const action=b.dataset.action,confirmation=await askStaffAction({title:"Review safety report",message:action==="block"?"Block this account until a Safety reviewer lifts the restriction?":`Record ${action} for this report?`,confirmLabel:action==="block"?"Block until reviewed":action.charAt(0).toUpperCase()+action.slice(1),danger:["ban","block","suspend"].includes(action),noteLabel:"Private reviewer note (optional)"});if(!confirmation)return;b.disabled=true;try{await api("resolve-report",{id:b.dataset.report,note:confirmation.note,moderation:action});await loadArea("safety");}catch(e){showStaffNotice(root,e.message,true);b.disabled=false;}});
    root.querySelectorAll("[data-ach]").forEach(b=>b.onclick=async()=>{const decision=b.dataset.decision,confirmation=await askStaffAction({title:"Review achievement",message:`Record ${decision} for this achievement?`,confirmLabel:decision==="approved"?"Approve":"Decline",danger:decision!=="approved"});if(!confirmation)return;b.disabled=true;try{await api("review-achievement",{id:b.dataset.ach,decision});await loadArea("safety");}catch(e){showStaffNotice(root,e.message,true);b.disabled=false;}});
    root.querySelectorAll("[data-application]").forEach(b=>b.onclick=async()=>{const decision=b.dataset.decision,note=root.querySelector(`[data-note="${CSS.escape(b.dataset.application)}"]`)?.value||"";if(decision==="rejected" && note.trim().length<5){showStaffNotice(root,"Enter a reason the mentor can see (at least 5 characters).",true);return;}const confirmation=await askStaffAction({title:"Review mentor application",message:`Record ${decision} for this mentor application?`,confirmLabel:decision==="verified"?"Verify mentor":"Reject application",danger:decision!=="verified"});if(!confirmation)return;b.disabled=true;try{await api("review-mentor-application",{requestId:b.dataset.application,decision,note});await loadArea("safety");}catch(e){showStaffNotice(root,e.message,true);b.disabled=false;}});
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
    root.querySelector(".dashboard-heading").outerHTML=staffAreaHeader("FINANCE OPERATIONS / SETTLEMENTS","Revenue control","Review Meridian fees, captured bookings, mentor payouts, and refunds.","Finance team access",[["Captured payments",numberFormat.format(captured.length),"in the current ledger"],["Pending refunds",numberFormat.format(refundPending.length),"awaiting confirmation"],["Awaiting payout",moneyFormat.format(awaiting),"mentor share"],["Ledger records",numberFormat.format(rows.length),"loaded for review"]]);
  }
  async function metricsView(root) {
    const d=await api("metrics"), statuses=Object.entries(d.sessionStatuses||{}), statusTotal=statuses.reduce((sum,[,n])=>sum+(Number(n)||0),0);
    root.innerHTML=`<div class="dashboard-heading"><div><span class="eyebrow">MERIDIAN PULSE</span><h2>Platform metrics</h2><p>A snapshot of sessions, community and safety activity.</p></div><span class="data-period">Live platform totals</span></div><div class="kpi-grid metrics-kpis">${metricTile("Sessions",numberFormat.format(d.sessionsTotal||0),`${numberFormat.format(d.sessionsLast30Days||0)} in the last 30 days`)}${metricTile("Learners",numberFormat.format(d.learnerAccounts||0),"Student accounts")}${metricTile("Mentors",numberFormat.format(d.mentorAccounts||0),"Mentor accounts")}${metricTile("Available mentors",numberFormat.format(d.availableMentors||0),"Currently available")}${metricTile("Open reports",numberFormat.format(d.openReports||0),"In the safety queue")}${metricTile("Sessions · 30 days",numberFormat.format(d.sessionsLast30Days||0),"Newly created")}</div><div class="chart-grid">${chartCard("Session activity",lineChart(d.dailySessions||[],"Sessions created each day over the last 30 days"))}${chartCard("Session outcomes",statusBars(statuses,statusTotal))}</div>`;
    root.querySelector(".dashboard-heading").outerHTML=staffAreaHeader("MERIDIAN PULSE / LIVE INTELLIGENCE","Platform overview","Operational signals across learning, mentoring, and community safety.","Metrics team access",[["Sessions · 30 days",numberFormat.format(d.sessionsLast30Days||0),"recent activity"],["Learners",numberFormat.format(d.learnerAccounts||0),"student accounts"],["Available mentors",numberFormat.format(d.availableMentors||0),"currently visible"],["Open reports",numberFormat.format(d.openReports||0),"safety queue"]]);
  }
  async function adminView(root) {
    const d=await api("admin-staff");
    const list=d.staff.length?d.staff.map(s=>`<div class="row staff-row"><div><strong>${esc(s.display_name)} <span class="muted">@${esc(s.username)}</span></strong><small>${esc(s.recovery_email)} · ${esc(s.status)} · ${s.roles.map(esc).join(", ")||"No roles"}</small></div><div class="actions">${["safety","finance","metrics","admin"].map(r=>`<button data-role-user="${esc(s.user_id)}" data-role="${r}" data-grant="${!s.roles.includes(r)}">${s.roles.includes(r)?"Remove ":"Grant "}${r}</button>`).join("")}<button data-status-user="${esc(s.user_id)}" data-status="${s.status==="active"?"suspended":"active"}">${s.status==="active"?"Suspend":"Reactivate"}</button><button data-recover-user="${esc(s.user_id)}">Start passkey recovery</button></div></div>`).join(""):empty("No staff accounts yet.");
    const byDay=new Map(), dayParts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}), dayLabel=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",weekday:"long",day:"numeric",month:"long",year:"numeric"}), timeLabel=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",hour:"numeric",minute:"2-digit",second:"2-digit",hour12:true,timeZoneName:"short"});
    (d.activity||[]).forEach(x=>{const date=new Date(x.created_at), key=dayParts.format(date);if(!byDay.has(key))byDay.set(key,{label:dayLabel.format(date),items:[]});byDay.get(key).items.push(x);});
    const activityGroups=[...byDay.values()].map((group,index)=>`<details class="activity-day" ${index===0?"open":""}><summary><span>${esc(group.label)}</span><span class="activity-day-count">${group.items.length} ${group.items.length===1?"entry":"entries"}</span></summary><div class="activity-day-entries">${group.items.map(x=>{const date=new Date(x.created_at), target=[x.target_type,x.target_id].filter(Boolean).join(" · ");return `<article class="activity-entry"><div class="activity-entry-main"><div class="activity-entry-title"><strong>${esc(x.actor_username)}</strong><span>${esc(String(x.action||"Activity").replaceAll("_"," "))}</span></div>${target?`<small>${esc(target)}</small>`:""}${x.details&&Object.keys(x.details).length?`<details class="activity-more"><summary>View event details</summary><small>${esc(JSON.stringify(x.details))}</small></details>`:""}</div><time datetime="${esc(x.created_at)}">${esc(timeLabel.format(date))}</time></article>`;}).join("")}</div></details>`).join("");
    const activityCard=`<details class="card wide-card activity-log-card"><summary class="activity-log-summary"><span><span class="eyebrow">AUDIT TRAIL</span><strong>Recent staff activity</strong></span><span class="activity-log-hint">${d.activity.length} latest records · expand</span></summary><div class="activity-log-content"><p class="small muted">Grouped by India date. When this page opens, routine page-view records older than 90 days are removed. Moderation and account-change records are retained.</p>${activityGroups||empty("No staff actions have been recorded yet.")}</div></details>`;
    root.innerHTML=card("Staff accounts",list,true)+card("Invite staff",`<p>Generate a single-use invitation. The code is shown once and expires after 48 hours.</p><form id="invite-form"><label>Staff role(s)<select name="roles" multiple size="4"><option value="safety">Safety reviewer</option><option value="finance">Finance</option><option value="metrics">Metrics</option><option value="admin">Admin</option></select></label><small class="muted">Hold Ctrl (Windows) or Command (Mac) to select multiple roles.</small><button class="button primary" type="submit">Create invitation</button><div class="message" id="invite-message"></div></form>`)+activityCard;
    const activeStaff=d.staff.filter(s=>s.status==="active").length, assignedRoles=d.staff.reduce((count,s)=>count+s.roles.length,0);
    root.insertAdjacentHTML("afterbegin",staffAreaHeader("ADMINISTRATION / ACCESS CONTROL","Admin console","Manage staff access, issue invitations, and inspect the accountable action trail.","Administrator access",[["Active staff",numberFormat.format(activeStaff),"enabled accounts"],["Assigned roles",numberFormat.format(assignedRoles),"across staff"],["Recent audit records",numberFormat.format(d.activity.length),"latest events"]]));
    $("#invite-form").onsubmit=async e=>{e.preventDefault();const roles=[...e.currentTarget.elements.roles.selectedOptions].map(x=>x.value);try{const r=await api("create-invite",{roles});$("#invite-message").innerHTML=`One-time code (copy now):<br><code>${esc(r.invitationCode)}</code>`;}catch(err){$("#invite-message").textContent=err.message;}};
    root.querySelectorAll("[data-role-user]").forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api("admin-set-staff-role",{userId:b.dataset.roleUser,role:b.dataset.role,grant:b.dataset.grant==="true"});await adminView(root);}catch(e){showStaffNotice(root,e.message,true);b.disabled=false;}});
    root.querySelectorAll("[data-status-user]").forEach(b=>b.onclick=async()=>{const status=b.dataset.status,confirmation=await askStaffAction({title:"Change staff account status",message:`${status} this staff account?`,confirmLabel:status==="suspended"?"Suspend account":"Reactivate account",danger:status==="suspended"});if(!confirmation)return;b.disabled=true;try{await api("admin-set-staff-status",{userId:b.dataset.statusUser,status});await adminView(root);}catch(e){showStaffNotice(root,e.message,true);b.disabled=false;}});
    root.querySelectorAll("[data-recover-user]").forEach(b=>b.onclick=async()=>{const confirmation=await askStaffAction({title:"Start passkey recovery",message:"Suspend this staff account and email a one-time passkey recovery code to its saved recovery address?",confirmLabel:"Start recovery",danger:true});if(!confirmation)return;b.disabled=true;try{const r=await api("admin-start-recovery",{userId:b.dataset.recoverUser});await adminView(root);showStaffNotice(root,r.message);}catch(e){showStaffNotice(root,e.message,true);b.disabled=false;}});
  }
})();
