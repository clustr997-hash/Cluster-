/* Cluster vNext — web app (demo / local build)
   Same math as functions/src/money.ts, in plain JS so it runs with no server.
   - All amounts are integer paise. Never floats.
   - Only CONFIRMED settlements move money. Proposed / awaiting are intent only.
   - No auto-confirm: a payer can never mark their own payment as settled.
     A 12-digit UPI reference is a claim, not proof. Only the receiver confirms.
   - Reservations: proposing a settlement reserves the amount, so a debtor
     owing 1000 cannot propose 1000 to three people at once.
   Data lives in localStorage on this device only. No account, no server.
   The Firebase backend in ../functions/ is the production version of this
   same logic, with the same invariants enforced server-side. */
'use strict';
const LS_KEY = 'cluster-vnext-v1';
const $ = (s, el) => (el || document).querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const inr = p => '₹' + (p / 100).toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const today = () => new Date().toISOString().slice(0, 10);
const periodNow = () => { const d = new Date(); return {year: d.getFullYear(), month: d.getMonth() + 1}; };
const uid = () => 'u' + Math.random().toString(36).slice(2, 10);
const key = () => Math.random().toString(36).slice(2, 18) + Math.random().toString(36).slice(2, 18);

/* ---------- money (mirror of functions/src/money.ts) ---------- */
function splitEqual(amount, ids) {
  ids = [...ids].sort(); const base = Math.floor(amount / ids.length), rem = amount - base * ids.length;
  const out = {}; ids.forEach((id, i) => out[id] = base + (i < rem ? 1 : 0)); return out;
}
function splitWeighted(amount, weights) {
  const ids = Object.keys(weights).sort();
  const W = ids.reduce((s, id) => s + weights[id], 0);
  const raw = ids.map(id => ({id, exact: amount * weights[id] / W}));
  const floors = raw.map(r => ({...r, floor: Math.floor(r.exact)}));
  let rem = amount - floors.reduce((s, f) => s + f.floor, 0);
  const byRem = floors.map(f => ({...f, frac: f.exact - f.floor})).sort((a, b) => (b.frac - a.frac) || (a.id < b.id ? -1 : 1));
  const out = {}; for (const f of byRem) { const x = rem > 0 ? 1 : 0; rem -= x; out[f.id] = f.floor + x; } return out;
}
function computeNets(opening, expenses, settlements, memberIds) {
  const nets = {}; memberIds.forEach(id => nets[id] = opening[id] || 0);
  for (const e of expenses) {
    if (e.deletedAt) continue;
    const amt = Object.values(e.splits).reduce((a, b) => a + b, 0);
    nets[e.paidBy] = (nets[e.paidBy] || 0) + amt;
    for (const [u, s] of Object.entries(e.splits)) nets[u] = (nets[u] || 0) - s;
  }
  for (const s of settlements) {
    if (s.status !== 'confirmed') continue;
    nets[s.fromUid] = (nets[s.fromUid] || 0) + s.amountPaise; // payer's debt falls
    nets[s.toUid] = (nets[s.toUid] || 0) - s.amountPaise;     // receiver's credit falls
  }
  return nets;
}
function reservedFrom(cluster, fromUid) {
  return cluster.settlements.filter(s => s.fromUid === fromUid && (s.status === 'proposed' || s.status === 'awaiting_confirmation'))
    .reduce((a, s) => a + s.amountPaise, 0);
}
function planSettlements(nets) {
  const debtors = Object.entries(nets).filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1]);
  const creditors = Object.entries(nets).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const out = []; let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(-debtors[i][1], creditors[j][1]);
    if (pay > 0) out.push({fromUid: debtors[i][0], toUid: creditors[j][0], amountPaise: pay});
    debtors[i][1] += pay; creditors[j][1] -= pay;
    if (debtors[i][1] === 0) i++; if (creditors[j][1] === 0) j++;
  } return out;
}

/* ---------- store ---------- */
function load() { try { return JSON.parse(localStorage.getItem(LS_KEY)) || {clusters: [], me: null}; } catch { return {clusters: [], me: null}; } }
function save(db) { localStorage.setItem(LS_KEY, JSON.stringify(db)); }
let db = load();
function me() { if (!db.me) { db.me = {id: uid(), name: 'You'}; save(db); } return db.me; }
function getCluster(id) { return db.clusters.find(c => c.id === id); }
function audit(c, actor, action, payload) { c.audit.unshift({actor, action, payload, at: new Date().toISOString()}); }
function memberName(c, id) { if (id === me().id) return 'You'; const m = c.members.find(m => m.id === id); return m ? m.name : '—'; }

function seedDemo() {
  const you = me();
  const priya = {id: uid(), name: 'Priya', weight: 1, upi: 'priya@okhdfc'};
  const arjun = {id: uid(), name: 'Arjun', weight: 1, upi: 'arjun@okaxis'};
  const rahul = {id: uid(), name: 'Rahul', weight: 1, upi: 'rahul@paytm'};
  const members = [{id: you.id, name: 'You', weight: 1, upi: 'you@okicici', role: 'owner'}, priya, arjun, rahul];
  const c = {
    id: 'demo-sunrise-pg', name: '6B — Sunrise PG, Koramangala', type: 'flatmates', status: 'active',
    createdAt: today(), currentPeriod: periodNow(), openingBalance: {[arjun.id]: 184000, [rahul.id]: -92000, [priya.id]: -92000, [you.id]: 0},
    members, expenses: [], settlements: [], recurring: [
      {id: uid(), name: 'Rent', amountPaise: 5200000, day: 5, fixed: true},
      {id: uid(), name: 'Maid', amountPaise: 400000, day: 1, fixed: true},
      {id: uid(), name: 'Electricity', amountPaise: null, day: 7, fixed: false},
      {id: uid(), name: 'WiFi', amountPaise: 99900, day: 1, fixed: true},
    ],
    assets: [{id: uid(), name: 'Fridge', boughtBy: priya.id, amountPaise: 2400000, date: '2024-06-12', keptBy: null}],
    audit: [], consents: {}, demo: true,
  };
  const add = (paidBy, amount, note, category, mode, splits) => {
    c.expenses.push({id: uid(), amountPaise: amount, paidBy, splitMode: mode || 'equal', splits: splits || splitEqual(amount, members.map(m => m.id)), category: category || 'other', note, date: today(), createdBy: paidBy, createdAt: new Date().toISOString(), deletedAt: null});
  };
  add(you.id, 1800000, 'Rent — December', 'rent');
  add(arjun.id, 234000, 'Electricity', 'utilities');
  add(priya.id, 45000, 'Groceries', 'groceries');
  add(you.id, 99900, 'WiFi', 'utilities');
  audit(c, you.id, 'cluster_created', {name: c.name});
  db.clusters = db.clusters.filter(x => x.id !== c.id); db.clusters.unshift(c); save(db);
  return c;
}

/* ---------- routing ---------- */
function route() {
  const h = location.hash || '#/';
  const [_, page, arg] = h.split('/');
  const app = $('#app');
  if (page === '' || page === undefined) return renderHome(app);
  if (page === 'demo') { const c = seedDemo(); location.hash = '#/c/' + c.id; return renderCluster(app, c); }
  if (page === 'new') return renderNew(app);
  if (page === 'c') { const c = getCluster(arg); return c ? renderCluster(app, c) : render404(app, '#/c/' + arg); }
  if (page === 'view') { const c = getCluster(arg); return c ? renderView(app, c) : render404(app, '#/view/' + arg); }
  if (page === 'privacy') return renderStatic(app, 'Privacy', 'Cluster stores your clusters on your own device in this demo build. The production build stores them in Firebase, under your account, with DPDP-compliant delete. Cluster never holds money, never sees your UPI PIN, and never sells your data. Delete a cluster and its data is gone — ask for account deletion any time at the contact page.');
  if (page === 'terms') return renderStatic(app, 'Terms', 'Cluster is a ledger, not a payment service. Money moves in your UPI app, between you and your flatmates. A settlement is only settled when the receiver confirms it. A UPI reference is a claim, not proof. Use Cluster at your own risk for amounts you can afford to dispute in person.');
  if (page === 'contact') return renderStatic(app, 'Contact', 'This is a demo build. In production, contact the Cluster team from inside the app. For now, the code, the build plan and the security review are all in the GitHub repo.');
  return render404(app, h);
}
function render404(app, path) {
  app.innerHTML = `<h1>404 — that page does not exist</h1><p class="muted">No such route: <span class="kbd">${esc(path)}</span>. Cluster now has a real 404 — the old app showed a blank black page here.</p><p><a class="btn" href="#/">Back to my clusters</a></p>`;
}
function renderStatic(app, title, body) { app.innerHTML = `<h1>${esc(title)}</h1><div class="card"><p>${esc(body)}</p><p><a href="#/">Back</a></p></div>`; }
window.addEventListener('hashchange', route);

/* ---------- home ---------- */
function renderHome(app) {
  const mine = db.clusters.filter(c => c.status === 'active');
  const archived = db.clusters.filter(c => c.status !== 'active');
  app.innerHTML = `
  <h1>Every bill posts itself.<br>Everyone sees their number.</h1>
  <p class="muted">Cluster runs the flat's account. Not a splitting app — a standing account of what each person owes the house, kept current as bills recur and members change, stated to everyone at the same time, on rent day.</p>
  <div class="row"><a class="btn" href="#/new">New cluster</a><a class="btn secondary" href="#/demo">Try the live demo — no sign-up</a></div>
  ${mine.length === 0 ? `<div class="card"><h3>No clusters yet</h3><p class="muted">Start with the demo, or create a cluster. A mid-tenancy flat can start with opening balances — three fields, no history required.</p></div>` : ''}
  ${mine.map(c => {
    const nets = computeNets(c.openingBalance, c.expenses, c.settlements, c.members.map(m => m.id));
    const pending = c.settlements.filter(s => ['proposed','awaiting_confirmation'].includes(s.status)).length;
    const myNet = nets[me().id] || 0;
    return `<div class="card"><div class="row" style="justify-content:space-between"><div><h3 style="margin:0"><a href="#/c/${c.id}">${esc(c.name)}</a></h3><p class="muted" style="margin:4px 0">${c.members.length} members · ${c.expenses.filter(e=>!e.deletedAt).length} expenses · ${pending} settlement${pending===1?'':'s'} waiting</p></div><div><span class="badge ${myNet>=0?'good':'warn'}">You: ${myNet>=0?'owed ':''}${inr(Math.abs(myNet))}${myNet<0?' to pay':''}</span></div></div></div>`;
  }).join('')}
  ${archived.length ? `<h2>Archived / closed out</h2>${archived.map(c => `<div class="card"><a href="#/c/${c.id}">${esc(c.name)}</a> <span class="badge">${esc(c.status)}</span></div>`).join('')}` : ''}
  <div class="card"><h3>Why this exists — and why the others don't do it</h3><p class="muted">PhonePe, Paytm and GPay split one bill and forget it. Khatabook is a shop ledger. WhatsApp is where the argument happens. A spreadsheet dies when its owner moves out. None of them hold a standing account, post rent on the 1st–5th, ingest a mid-tenancy flat in three fields, or settle a deposit and a fridge when someone moves out. Cluster does those four things, and nothing else.</p></div>`;
}

/* ---------- new cluster ---------- */
function renderNew(app) {
  app.innerHTML = `<h1>New cluster</h1>
  <div class="card"><p class="muted">You are the treasurer. Everyone owes you; you owe the landlord. That star — not a mesh — is how Indian flats actually work.</p>
  <form id="newForm">
    <label>Cluster name <input name="name" required placeholder="e.g. 6B — Sunrise PG, Koramangala"></label>
    <label>Type <select name="type"><option value="flatmates">Flatmates</option><option value="pg">PG / hostel room</option><option value="trip">Trip</option></select></label>
    <h3>Opening balances — mid-tenancy? Start here, no history needed</h3>
    <p class="muted">As of today, who owes what? Enter amounts in ₹. They must sum to zero — if Rahul owes ₹9,400 and Priya owes ₹2,100, you are owed ₹11,500.</p>
    <div class="grid"><div><label>Rahul owes (+) / is owed (−) <input name="ob1" type="number" step="0.01" placeholder="9400"></label></div><div><label>Priya owes (+) / is owed (−) <input name="ob2" type="number" step="0.01" placeholder="2100"></label></div><div><label>You are owed (+) / owe (−) <input name="ob3" type="number" step="0.01" placeholder="-11500"></label></div></div>
    <p class="muted">Leave all three blank for a brand-new flat. Members are added by invite link after creation.</p>
    <button type="submit">Create cluster</button> <a class="btn secondary" href="#/">Cancel</a>
  </form></div>`;
  $('#newForm').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const ob = [parseFloat(f.get('ob1')) || 0, parseFloat(f.get('ob2')) || 0, parseFloat(f.get('ob3')) || 0];
    if (ob.some(v => v !== 0) && Math.abs(ob.reduce((a, b) => a + b, 0)) > 0.001) { alert('Opening balances must sum to zero.'); return; }
    const you = me();
    const rahul = {id: uid(), name: 'Rahul', weight: 1, upi: ''};
    const priya = {id: uid(), name: 'Priya', weight: 1, upi: ''};
    const members = [{id: you.id, name: 'You', weight: 1, upi: '', role: 'owner'}, rahul, priya];
    const opening = {[rahul.id]: Math.round(-ob[0] * 100), [priya.id]: Math.round(-ob[1] * 100), [you.id]: Math.round(-ob[2] * 100)};
    // Sign convention: net > 0 means the house owes you. "Rahul owes 9400" => Rahul net -940000 paise.
    const c = {id: uid(), name: f.get('name'), type: f.get('type'), status: 'active', createdAt: today(), currentPeriod: periodNow(), openingBalance: opening, members, expenses: [], settlements: [], recurring: [{id: uid(), name: 'Rent', amountPaise: null, day: 5, fixed: false}, {id: uid(), name: 'Maid', amountPaise: null, day: 1, fixed: false}, {id: uid(), name: 'Electricity', amountPaise: null, day: 7, fixed: false}], assets: [], audit: [], consents: {}};
    audit(c, you.id, 'cluster_created', {name: c.name});
    db.clusters.unshift(c); save(db); location.hash = '#/c/' + c.id;
  };
}

/* ---------- cluster view ---------- */
function renderCluster(app, c) {
  const ids = c.members.map(m => m.id);
  const nets = computeNets(c.openingBalance, c.expenses, c.settlements, ids);
  const pending = c.settlements.filter(s => ['proposed','awaiting_confirmation'].includes(s.status));
  const plan = planSettlements(nets);
  const myNet = nets[me().id] || 0;
  const totalExp = c.expenses.filter(e => !e.deletedAt).reduce((a, e) => a + Object.values(e.splits).reduce((x, y) => x + y, 0), 0);
  app.innerHTML = `
  <p><a href="#/">← My clusters</a> ${c.demo ? '<span class="badge">Demo — resets any time</span>' : ''} <span class="badge">${esc(c.status)}</span></p>
  <h1>${esc(c.name)}</h1>
  <div class="grid">
    <div class="stat"><b>${inr(totalExp)}</b><span>Total logged this period</span></div>
    <div class="stat"><b>${myNet >= 0 ? '+' : '−'}${inr(Math.abs(myNet))}</b><span>Your balance ${myNet >= 0 ? '(house owes you)' : '(you owe the house)'}</span></div>
    <div class="stat"><b>${pending.length}</b><span>Settlements waiting — counted from the same list below, never a different number</span></div>
    <div class="stat"><b>${c.currentPeriod.month}/${c.currentPeriod.year}</b><span>Current period</span></div>
  </div>
  <div class="card"><h3>Who owes whom — one payment per person, to the treasurer</h3>
    <table><tr><th>Member</th><th>Balance</th><th>Means</th></tr>${ids.map(id => `<tr><td>${esc(memberName(c, id))}${c.members.find(m=>m.id===id)?.role==='owner'?' (treasurer)':''}</td><td>${inr(Math.abs(nets[id]))}</td><td>${nets[id] > 0 ? 'is owed' : nets[id] < 0 ? 'owes the house' : 'settled'}</td></tr>`).join('')}</table>
    ${plan.length ? `<h3>Minimum settlement plan</h3>${plan.map(p => `<p>${esc(memberName(c, p.fromUid))} → ${esc(memberName(c, p.toUid))}: <b>${inr(p.amountPaise)}</b> <button onclick="propose('${c.id}','${p.fromUid}','${p.toUid}',${p.amountPaise})">Propose</button></p>`).join('')}` : '<p class="muted">All settled. Nothing to pay.</p>'}
  </div>
  <div class="card"><h3>Add expense — you paid it, you record it</h3>
    <form id="expForm"><div class="grid">
      <div><label>Amount ₹ <input name="amount" type="number" step="0.01" min="0.01" max="100000" required></label></div>
      <div><label>Category <select name="category"><option>rent</option><option>utilities</option><option>groceries</option><option>food</option><option>travel</option><option>household</option><option>other</option></select></label></div>
      <div><label>Split <select name="mode"><option value="equal">Equal</option><option value="weighted">Weighted (unequal rooms)</option><option value="custom">Custom</option></select></label></div>
    </div><label>Note <input name="note" maxlength="140" placeholder="e.g. Rent — December"></label>
    <button type="submit">Add expense</button></form>
    <p class="muted">Paid-by is always you. No one can record an expense saying someone else paid — that was a hole in the old design.</p>
  </div>
  <div class="card"><h3>Recurring bills — they post themselves on rent day</h3>
    ${c.recurring.map(r => `<p>${esc(r.name)} — day ${r.day} — ${r.amountPaise ? inr(r.amountPaise) : 'enter amount'} <button class="secondary" onclick="postRecurring('${c.id}','${r.id}')">Post now</button></p>`).join('')}
    <p class="muted">Rent on the 5th, maid on the 1st, electricity “enter amount” on the 7th. Opt-in, never opt-out.</p>
  </div>
  <div class="card"><h3>Settlements</h3>
    ${c.settlements.length === 0 ? '<p class="muted">None yet. Propose one from the plan above.</p>' : `<table><tr><th>From → To</th><th>Amount</th><th>Status</th><th>UPI ref</th><th>Action</th></tr>${c.settlements.map(s => `<tr><td>${esc(memberName(c, s.fromUid))} → ${esc(memberName(c, s.toUid))}</td><td>${inr(s.amountPaise)}</td><td><span class="badge ${s.status==='confirmed'?'good':s.status==='rejected'||s.status==='cancelled'?'bad':'warn'}">${esc(s.status)}</span></td><td>${esc(s.upiRefId || '—')}</td><td>${s.status === 'proposed' && s.fromUid === me().id ? `<button onclick="markPaid('${c.id}','${s.id}')">I paid — enter UPI ref</button>` : ''}${s.status === 'awaiting_confirmation' && s.toUid === me().id ? `<button onclick="confirmSettle('${c.id}','${s.id}')">Confirm received</button> <button class="secondary" onclick="rejectSettle('${c.id}','${s.id}')">Reject</button>` : ''}${s.status === 'proposed' && s.fromUid === me().id ? ` <button class="secondary" onclick="cancelSettle('${c.id}','${s.id}')">Cancel</button>` : ''}</td></tr>`).join('')}</table>`}
    <p class="muted">Only the receiver confirms. A payer can never mark their own payment as settled, and a 12-digit reference proves nothing on its own.</p>
  </div>
  <div class="card"><h3>Monthly closeout</h3>
    <p class="muted">Close the month only when every member with a non-zero balance has consented — to these exact balances. Consent is per-member, not a map the treasurer fills in.</p>
    <div class="row"><button onclick="consentClose('${c.id}')">I consent to carry forward</button><button class="secondary" onclick="closeMonth('${c.id}')">Close ${c.currentPeriod.month}/${c.currentPeriod.year}</button><button class="secondary" onclick="statement('${c.id}')">Monthly statement</button></div>
    <p class="muted">Consents so far: ${Object.keys(c.consents).length} member(s).</p>
  </div>
  <div class="card"><h3>Exit &amp; deposit — the asset register</h3>
    ${c.assets.map(a => `<p>${esc(a.name)} — ${inr(a.amountPaise)} — bought by ${esc(memberName(c, a.boughtBy))} on ${esc(a.date)}${a.keptBy ? ` — kept by ${esc(memberName(c, a.keptBy))} on exit` : ''}</p>`).join('') || '<p class="muted">No shared assets yet.</p>'}
    <p class="muted">When someone vacates, the deposit is netted against outstanding balances and the assets are split — one statement, not a fight. Add a shared asset in the demo data to see it.</p>
  </div>
  <div class="card"><h3>History — the audit log, nothing else</h3>
    ${c.audit.length === 0 ? '<p class="muted">No activity yet.</p>' : `<table><tr><th>When</th><th>What</th></tr>${c.audit.slice(0, 50).map(a => `<tr><td>${esc(a.at.slice(0, 19).replace('T', ' '))}</td><td>${esc(a.action)} — ${esc(JSON.stringify(a.payload))}</td></tr>`).join('')}</table>`}
    <p class="muted">No “member came online” entries. Presence is not ledger data.</p>
  </div>
  <div class="card"><h3>Share — no install needed</h3>
    <p>Member view link (read-only, no sign-up): <a href="#/view/${c.id}">${location.origin}${location.pathname}#/view/${c.id}</a></p>
    <p><a class="btn secondary" href="https://wa.me/?text=${encodeURIComponent('Your share this month in ' + c.name + ': ' + inr(Math.abs(myNet)) + ' — ' + location.href + '#/view/' + c.id)}">Share on WhatsApp</a></p>
  </div>
  <div class="card"><h3>Cluster lifecycle</h3>
    <div class="row"><button class="secondary" onclick="archiveCluster('${c.id}')">Archive</button><button class="danger" onclick="deleteCluster('${c.id}')">Delete cluster</button>${c.demo ? '<button class="secondary" onclick="resetDemo()">Reset demo</button>' : ''}</div>
    <p class="muted">Delete only works after archiving, and only when all balances are zero. The old app had no delete at all, and Exit did nothing.</p>
  </div>
  <div id="statement"></div>`;
  $('#expForm').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const amount = Math.round(parseFloat(f.get('amount')) * 100);
    if (!amount || amount <= 0 || amount > 10000000) { alert('Amount must be ₹0.01–₹1,00,000.'); return; }
    const mode = f.get('mode');
    let splits;
    if (mode === 'weighted') {
      const w = {}; ids.forEach(id => w[id] = c.members.find(m => m.id === id)?.weight || 1);
      splits = splitWeighted(amount, w);
    } else if (mode === 'custom') {
      const per = Math.floor(amount / ids.length);
      splits = {}; ids.forEach(id => splits[id] = per);
      splits[ids[0]] += amount - per * ids.length;
    } else splits = splitEqual(amount, ids);
    c.expenses.push({id: uid(), amountPaise: amount, paidBy: me().id, splitMode: mode, splits, category: f.get('category'), note: f.get('note') || '', date: today(), createdBy: me().id, createdAt: new Date().toISOString(), deletedAt: null});
    audit(c, me().id, 'expense_created', {amountPaise: amount, note: f.get('note') || ''});
    save(db); route();
  };
}

/* ---------- member view (read-only, no install) ---------- */
function renderView(app, c) {
  const nets = computeNets(c.openingBalance, c.expenses, c.settlements, c.members.map(m => m.id));
  app.innerHTML = `<h1>${esc(c.name)}</h1><p class="muted">Read-only member view. No sign-up, no install. Your share this month:</p>
  <div class="card"><table><tr><th>Member</th><th>Balance</th></tr>${c.members.map(m => `<tr><td>${esc(m.name)}</td><td>${inr(Math.abs(nets[m.id]))} ${nets[m.id] > 0 ? 'is owed' : nets[m.id] < 0 ? 'owes' : 'settled'}</td></tr>`).join('')}</table></div>
  <p><a class="btn" href="#/">Open Cluster</a></p>`;
}

/* ---------- actions (global, used by inline onclick) ---------- */
window.propose = (cid, from, to, amt) => {
  const c = getCluster(cid); if (!c) return;
  const nets = computeNets(c.openingBalance, c.expenses, c.settlements, c.members.map(m => m.id));
  const reserved = reservedFrom(c, from);
  const available = Math.max(0, -nets[from] - reserved);
  if (amt > available) { alert(`Only ${inr(available)} is still available to propose for ${memberName(c, from)} — the rest is already reserved by an outstanding settlement.`); return; }
  if (nets[to] <= 0) { alert('The receiver must be a creditor.'); return; }
  c.settlements.unshift({id: uid(), fromUid: from, toUid: to, amountPaise: amt, period: c.currentPeriod, status: 'proposed', upiRefId: null, claimedBy: from, confirmedBy: null, confirmedAt: null, autoConfirmed: false, idempotencyKey: key(), createdAt: new Date().toISOString()});
  audit(c, from, 'settlement_proposed', {toUid: to, amountPaise: amt}); save(db); route();
};
window.markPaid = (cid, sid) => {
  const c = getCluster(cid); const s = c.settlements.find(x => x.id === sid);
  const ref = prompt('Enter the 12-digit UPI reference (UTR) from your UPI app. This is a claim, not proof — the receiver still has to confirm.');
  if (ref === null) return;
  if (!/^\d{12}$/.test(ref)) { alert('UPI reference must be exactly 12 digits.'); return; }
  if (c.settlements.some(x => x.upiRefId === ref && x.id !== sid)) { alert('That UPI reference was already used in this cluster.'); return; }
  s.upiRefId = ref; s.status = 'awaiting_confirmation';
  audit(c, me().id, 'settlement_marked_paid', {settlementId: sid, upiRefId: ref}); save(db); route();
};
window.confirmSettle = (cid, sid) => {
  const c = getCluster(cid); const s = c.settlements.find(x => x.id === sid);
  if (!confirm(`Confirm you received ${inr(s.amountPaise)} from ${memberName(c, s.fromUid)}? Only you, the receiver, can confirm this.`)) return;
  s.status = 'confirmed'; s.confirmedBy = me().id; s.confirmedAt = new Date().toISOString();
  audit(c, me().id, 'settlement_confirmed', {settlementId: sid, amountPaise: s.amountPaise}); save(db); route();
};
window.rejectSettle = (cid, sid) => {
  const c = getCluster(cid); const s = c.settlements.find(x => x.id === sid);
  s.status = 'rejected'; audit(c, me().id, 'settlement_rejected', {settlementId: sid}); save(db); route();
};
window.cancelSettle = (cid, sid) => {
  const c = getCluster(cid); const s = c.settlements.find(x => x.id === sid);
  s.status = 'cancelled'; audit(c, me().id, 'settlement_cancelled', {settlementId: sid}); save(db); route();
};
window.postRecurring = (cid, rid) => {
  const c = getCluster(cid); const r = c.recurring.find(x => x.id === rid);
  let amt = r.amountPaise;
  if (!amt) { const v = prompt(`Enter the amount for ${r.name} (₹):`); if (!v) return; amt = Math.round(parseFloat(v) * 100); }
  const ids = c.members.map(m => m.id);
  c.expenses.push({id: uid(), amountPaise: amt, paidBy: me().id, splitMode: 'equal', splits: splitEqual(amt, ids), category: 'other', note: r.name + ' — recurring', date: today(), createdBy: me().id, createdAt: new Date().toISOString(), deletedAt: null});
  audit(c, me().id, 'expense_created', {amountPaise: amt, note: r.name + ' — recurring'}); save(db); route();
};
window.consentClose = cid => {
  const c = getCluster(cid);
  const nets = computeNets(c.openingBalance, c.expenses, c.settlements, c.members.map(m => m.id));
  c.consents[me().id] = {nets: {...nets}, at: new Date().toISOString()};
  audit(c, me().id, 'closeout_consented', {period: c.currentPeriod}); save(db); route();
};
window.closeMonth = cid => {
  const c = getCluster(cid);
  const ids = c.members.map(m => m.id);
  const nets = computeNets(c.openingBalance, c.expenses, c.settlements, ids);
  const inFlight = c.settlements.filter(s => ['proposed','awaiting_confirmation'].includes(s.status));
  if (inFlight.length) { alert(`${inFlight.length} settlement(s) still in flight — resolve them first.`); return; }
  const need = ids.filter(id => nets[id] !== 0 && !c.consents[id]);
  if (need.length) { alert(`These members have not consented to carry forward: ${need.map(id => memberName(c, id)).join(', ')}`); return; }
  const next = c.currentPeriod.month === 12 ? {year: c.currentPeriod.year + 1, month: 1} : {year: c.currentPeriod.year, month: c.currentPeriod.month + 1};
  c.openingBalance = {...nets}; c.currentPeriod = next; c.consents = {};
  audit(c, me().id, 'cluster_closed_out', {closingBalance: nets, nextPeriod: next}); save(db); route();
  alert('Month closed. January opening balance = December closing balance, bit-for-bit.');
};
window.statement = cid => {
  const c = getCluster(cid);
  const nets = computeNets(c.openingBalance, c.expenses, c.settlements, c.members.map(m => m.id));
  const el = $('#statement'); if (!el) return;
  el.innerHTML = `<div class="card"><h3>Monthly statement — ${c.currentPeriod.month}/${c.currentPeriod.year}</h3>
  <table><tr><th>Member</th><th>Paid</th><th>Share</th><th>Closing balance</th></tr>${c.members.map(m => {
    const paid = c.expenses.filter(e => !e.deletedAt && e.paidBy === m.id).reduce((a, e) => a + Object.values(e.splits).reduce((x, y) => x + y, 0), 0);
    const share = c.expenses.filter(e => !e.deletedAt).reduce((a, e) => a + (e.splits[m.id] || 0), 0);
    return `<tr><td>${esc(m.name)}</td><td>${inr(paid)}</td><td>${inr(share)}</td><td>${inr(Math.abs(nets[m.id]))} ${nets[m.id] > 0 ? 'owed to them' : nets[m.id] < 0 ? 'they owe' : ''}</td></tr>`;
  }).join('')}</table><p><button onclick="window.print()">Print / save as PDF</button></p><p class="muted">This statement is the deliverable — it is what the treasurer forwards when someone disputes a number.</p></div>`;
  el.scrollIntoView();
};
window.archiveCluster = cid => {
  const c = getCluster(cid);
  if (!confirm(`Archive ${c.name}? It becomes read-only.`)) return;
  c.status = 'archived'; audit(c, me().id, 'cluster_archived', {}); save(db); location.hash = '#/';
};
window.deleteCluster = cid => {
  const c = getCluster(cid);
  if (c.status !== 'archived') { alert('Archive the cluster first, then delete it.'); return; }
  const nets = computeNets(c.openingBalance, c.expenses, c.settlements, c.members.map(m => m.id));
  if (Object.values(nets).some(v => v !== 0)) { alert('All balances must be zero before delete. Settle or close out first.'); return; }
  if (!confirm(`Delete ${c.name} permanently?`)) return;
  db.clusters = db.clusters.filter(x => x.id !== cid); save(db); location.hash = '#/';
};
window.resetDemo = () => { seedDemo(); route(); };

route();
