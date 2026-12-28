// Editor Dashboard backend — zero dependencies (Node 18+).
// Pulls issues from YouTrack, normalizes them, and aggregates per month / week.
// Run:  node server.js     (no .env => demo data)

const http = require('http');
const fs = require('fs');
const path = require('path');

// ---------- config (.env) ----------
function loadEnv() {
  const p = path.join(__dirname, '.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnv();
const list = (s, d) => (s || d).split(',').map(x => x.trim()).filter(Boolean);
const CFG = {
  port: +process.env.PORT || 3000,
  url: (process.env.YOUTRACK_URL || '').replace(/\/$/, ''),
  token: process.env.YOUTRACK_TOKEN || '',
  project: process.env.YOUTRACK_PROJECT || '',
  // Custom-field names in YOUR YouTrack project:
  fCopywriter: process.env.FIELD_COPYWRITER || 'Copywriter',
  fEditor: process.env.FIELD_EDITOR || 'Editor',
  fState: process.env.FIELD_STATE || 'State',
  fDue: process.env.FIELD_DUE || 'Due Date',
  sheetId: process.env.SHEET_ID || '', // Foreign AI Creatives sheet; empty = not used
  ugcSheetId: process.env.UGC_SHEET_ID || '', // UGC (in-house) videos sheet; empty = not used
  ugcScriptSheetId: process.env.UGC_SCRIPT_SHEET_ID || '', // sheet where writers log UGC scripts (script name col I, writer col O)
  ugcScriptTab: process.env.UGC_SCRIPT_TAB || 'gid:0',
  ugcTab: process.env.UGC_TAB || 'gid:0', // 'gid:<number>' or a tab name
  storeSheetId: process.env.STORE_SHEET_ID || '', // Store Creatives Drive Link sheet (flat list, one tab); empty = not used
  storeTab: process.env.STORE_TAB || '', // tab name; blank = first tab
  lumusSheetId: process.env.LUMUS_SHEET_ID || '', // Lumus AI Creatives sheet; empty = not used
  editorSheetId: process.env.EDITOR_SHEET_ID || '', // Ad tracker sheet (scripts per copywriter); empty = not used
  editorTabs: list(process.env.EDITOR_TABS, 'Ad Tracker-foreign(AT),inhouse creatives (AT),Ad Tracker-foreign(LUMUS),Store Global,UGC-Ishita'), // tab names, comma-separated
  saFile: process.env.GOOGLE_SERVICE_ACCOUNT_FILE || '', // JSON key of a service account that has Viewer access to the sheets
  metaToken: process.env.META_ACCESS_TOKEN || '',
  metaVersion: process.env.META_API_VERSION || 'v21.0',
  metaAccounts: list(process.env.META_ACCOUNTS, ''), // optional extra ad-account ids; otherwise read from the sheets' "Meta AdAccountID" column
  metaResult: list(process.env.META_RESULT_ACTIONS, 'omni_purchase,purchase,mobile_app_install'), // first one found per ad is "results"
  metaTargetCpa: +process.env.META_TARGET_CPA || 0, // 0 = use the team median cost per result
  fViews: process.env.FIELD_VIEWS || '', // optional numeric field, e.g. "Views"
  doneStates: list(process.env.DONE_STATES, 'Done,Published,Verified,Fixed'),
  lookbackMonths: +process.env.LOOKBACK_MONTHS || 7,
  cacheSec: +process.env.CACHE_SECONDS || 300,
};
const ROSTER = {
  editors: list(process.env.EDITORS, 'Anil,Anurag,Vishnu,Deepak,Pratigya,Saurabh,Sanskriti,Sutikshan,Rohan,Ayan,Yash,Tarun'),
  copywriters: list(process.env.COPYWRITERS, 'Shreya Mantri,Samridhi,Khushi Aggarwal,Fatima,Samya'),
};
const EXCLUDE = list(process.env.EXCLUDE_NAMES, 'Sarthak,Avinash').map(x => x.toLowerCase()); // never shown, even if they appear in the sheets
const DEMO = !(CFG.url && CFG.token);

// ---------- YouTrack fetch ----------
const val = v => (v == null ? null : Array.isArray(v) ? v.map(val).join(', ') : v.fullName || v.name || v.login || v.presentation || v);

async function fetchYouTrack() {
  const since = new Date(); since.setMonth(since.getMonth() - CFG.lookbackMonths); since.setDate(1);
  const iso = since.toISOString().slice(0, 10);
  const q = `${CFG.project ? `project: {${CFG.project}} ` : ''}updated: ${iso} .. Today`;
  const fields = 'idReadable,summary,created,resolved,customFields(name,value(name,login,fullName,presentation))';
  const out = [];
  for (let skip = 0; ; skip += 100) {
    const u = `${CFG.url}/api/issues?query=${encodeURIComponent(q)}&fields=${encodeURIComponent(fields)}&$top=100&$skip=${skip}`;
    const r = await fetch(u, { headers: { Authorization: `Bearer ${CFG.token}`, Accept: 'application/json' } });
    if (!r.ok) throw new Error(`YouTrack ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const page = await r.json();
    out.push(...page);
    if (page.length < 100) break;
  }
  return out.map(i => {
    const f = n => (i.customFields || []).find(c => c.name === n)?.value;
    const due = f(CFG.fDue);
    const state = val(f(CFG.fState)) || 'Open';
    const done = CFG.doneStates.includes(state);
    return {
      id: i.idReadable, title: i.summary,
      created: i.created, resolved: i.resolved || (done ? i.created : null),
      due: typeof due === 'number' ? due : null,
      state, done,
      copywriter: val(f(CFG.fCopywriter)) || 'Unassigned',
      editor: val(f(CFG.fEditor)) || 'Unassigned',
      views: CFG.fViews ? Number(f(CFG.fViews)) || 0 : null,
    };
  });
}

// ---------- demo data (same shape as normalized YouTrack issues) ----------
function demoIssues() {
  let s = 42; const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const cws = [['Shreya Mantri', 1.0], ['Samridhi', 0.85], ['Khushi Aggarwal', 0.9], ['Fatima', 0.7], ['Samya', 0.8]];
  const eds = [['Anil', 1.0], ['Anurag', 0.9], ['Vishnu', 0.75], ['Deepak', 0.85], ['Pratigya', 0.95], ['Saurabh', 0.7], ['Sanskriti', 0.9], ['Sutikshan', 0.8], ['Rohan', 0.65], ['Ayan', 0.85], ['Yash', 0.75], ['Tarun', 0.8]];
  const states = ['Script Review', 'Editing', 'In Review', 'Backlog'];
  const topics = ['Shani Sade Sati', 'Rahu Ketu transit', 'Mangal Dosh', 'Love horoscope', 'Career in 2027', 'Vastu tips', 'Tarot weekly', 'Kaal Sarp Dosh', 'Gemstone myths', 'Numerology 7'];
  const out = []; const now = Date.now(); const D = 864e5; let n = 1000;
  const start = new Date(); start.setMonth(start.getMonth() - CFG.lookbackMonths); start.setDate(1);
  for (let t = start.getTime(); t < now; t += D) {
    const dow = new Date(t).getDay(); if (dow === 0) continue;
    const count = Math.round(1 + rnd() * 3);
    for (let k = 0; k < count; k++) {
      const [cw, cq] = cws[Math.floor(rnd() * cws.length)];
      const [ed, eq] = eds[Math.floor(rnd() * eds.length)];
      const created = t + rnd() * D;
      const turn = (2 + rnd() * 6 / eq) * D;
      const resolved = created + turn;
      const doneP = 0.55 + 0.4 * cq * eq;
      const done = resolved < now && rnd() < doneP;
      out.push({
        id: `AT-${n++}`, title: `${topics[Math.floor(rnd() * topics.length)]} #${n}`,
        created: Math.round(created), resolved: done ? Math.round(resolved) : null,
        due: Math.round(created + 5 * D), state: done ? 'Published' : states[Math.floor(rnd() * states.length)], done,
        copywriter: cw, editor: ed, views: done ? Math.round((8000 + rnd() * 90000) * cq) : null,
      });
    }
  }
  return out;
}

// ---------- aggregation ----------
const DAY = 864e5;
const pad = n => String(n).padStart(2, '0');
const monthKey = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthStart = k => new Date(+k.slice(0, 4), +k.slice(5) - 1, 1).getTime();
const monthEnd = k => new Date(+k.slice(0, 4), +k.slice(5), 1).getTime();
const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const r1 = x => Math.round(x * 10) / 10;
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

function weeksOf(s, e) {
  // Mon–Sun weeks overlapping [s, e), clipped to the range
  const weeks = [];
  let cur = s;
  while (cur < e) {
    const d = new Date(cur); const toSun = (7 - d.getDay()) % 7; // days until Sunday
    const end = Math.min(cur + (toSun + 1) * DAY, e);
    weeks.push({ from: cur, to: end });
    cur = end;
  }
  const a = new Date(s), b = new Date(e - 1), multi = a.getMonth() !== b.getMonth() || a.getFullYear() !== b.getFullYear();
  const dm = ts => { const d = new Date(ts); return multi ? `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })}` : String(d.getDate()); };
  return weeks.map((w, i) => ({ ...w, label: `W${i + 1}`, range: `${dm(w.from)}–${dm(w.to - 1)}` }));
}

function aggregate(issues, k, s, e) { // k = month of the range end (drives the 6-month trend)
  const inM = ts => ts != null && ts >= s && ts < e;
  const scripts = issues.filter(i => inM(i.created));
  const videos = issues.filter(i => i.done && inM(i.resolved));
  const weeks = weeksOf(s, e);
  const wIdx = ts => weeks.findIndex(w => ts >= w.from && ts < w.to);
  const turnaround = i => (i.resolved - i.created) / DAY;
  const onTime = i => (i.due ? i.resolved <= i.due : true);

  // trend: last 6 months
  const trend = [];
  const d0 = new Date(monthStart(k));
  for (let m = 5; m >= 0; m--) {
    const dd = new Date(d0.getFullYear(), d0.getMonth() - m, 1); const kk = `${dd.getFullYear()}-${pad(dd.getMonth() + 1)}`;
    const a = monthStart(kk), b = monthEnd(kk);
    trend.push({
      month: kk, label: dd.toLocaleString('en', { month: 'short' }),
      scripts: issues.filter(i => i.created >= a && i.created < b).length,
      videos: issues.filter(i => i.done && i.resolved >= a && i.resolved < b).length,
    });
  }

  // copywriters
  const cwMap = {};
  for (const i of scripts) (cwMap[i.copywriter] ||= []).push(i);
  const copywriters = Object.entries(cwMap).map(([name, arr]) => {
    const done = arr.filter(i => i.done);
    const viewed = done.filter(i => i.views != null);
    return {
      name, scripts: arr.length, approved: done.length, approvalRate: pct(done.length, arr.length),
      avgTurnaround: r1(avg(done.map(turnaround))), onTimeRate: pct(done.filter(onTime).length, done.length),
      totalViews: viewed.length ? viewed.reduce((x, i) => x + i.views, 0) : null,
      avgViews: viewed.length ? Math.round(avg(viewed.map(i => i.views))) : null,
      weekly: weeks.map((_, wi) => arr.filter(i => wIdx(i.created) === wi).length),
      recent: arr.sort((a, b) => b.created - a.created).slice(0, 5).map(i => ({ id: i.id, title: i.title, state: i.state, done: i.done, views: i.views })),
    };
  }).sort((a, b) => b.scripts - a.scripts);

  // editors
  const edMap = {};
  for (const i of videos) (edMap[i.editor] ||= []).push(i);
  const inProgress = {}; for (const i of issues) if (!i.done && i.editor !== 'Unassigned') inProgress[i.editor] = (inProgress[i.editor] || 0) + 1;
  const now = Date.now(); const curWeek = weeks.findIndex(w => now >= w.from && now < w.to);
  const editors = Object.entries(edMap).map(([name, arr]) => ({
    name, videos: arr.length, weekly: weeks.map((_, wi) => arr.filter(i => wIdx(i.resolved) === wi).length),
    avgTurnaround: r1(avg(arr.map(turnaround))), onTimeRate: pct(arr.filter(onTime).length, arr.length),
    inProgress: inProgress[name] || 0,
    avgViews: arr.filter(i => i.views != null).length ? Math.round(avg(arr.filter(i => i.views != null).map(i => i.views))) : null,
  })).sort((a, b) => b.videos - a.videos);

  // show roster members with no output as zero rows
  const known = (arr, n) => arr.some(x => x.name.toLowerCase().startsWith(n.toLowerCase()));
  const zeros = weeks.map(() => 0);
  for (const n of ROSTER.copywriters) if (!known(copywriters, n)) copywriters.push({ name: n, scripts: 0, approved: 0, approvalRate: 0, avgTurnaround: 0, onTimeRate: 0, totalViews: null, avgViews: null, weekly: zeros, recent: [] });
  for (const n of ROSTER.editors) if (!known(editors, n)) editors.push({ name: n, videos: 0, weekly: zeros, avgTurnaround: 0, onTimeRate: 0, inProgress: inProgress[n] || 0, avgViews: null });

  // overview
  const allTurn = videos.map(turnaround);
  const stateCounts = {};
  for (const i of issues.filter(i => !i.done)) stateCounts[i.state] = (stateCounts[i.state] || 0) + 1;
  const prev = trend[trend.length - 2] || { scripts: 0, videos: 0 };
  const delta = (cur, p) => (p ? Math.round(((cur - p) / p) * 100) : null);
  return {
    month: k, weeks: weeks.map(w => ({ label: w.label, range: w.range })), currentWeek: curWeek,
    hasViews: issues.some(i => i.views != null),
    overview: {
      scripts: scripts.length, videos: videos.length,
      scriptsDelta: delta(scripts.length, prev.scripts), videosDelta: delta(videos.length, prev.videos),
      completion: pct(scripts.filter(i => i.done).length, scripts.length),
      avgTurnaround: r1(avg(allTurn)), onTimeRate: pct(videos.filter(onTime).length, videos.length),
      pipeline: Object.entries(stateCounts).map(([state, count]) => ({ state, count })).sort((a, b) => b.count - a.count),
      activeCopywriters: copywriters.filter(c => c.scripts).length, activeEditors: editors.filter(e => e.videos).length,
      weeklyScripts: weeks.map((_, wi) => scripts.filter(i => wIdx(i.created) === wi).length),
      weeklyVideos: weeks.map((_, wi) => videos.filter(i => wIdx(i.resolved) === wi).length),
      trend,
      topCopywriter: copywriters.slice().sort((a, b) => b.approved - a.approved)[0]?.name || null,
      topEditor: editors[0]?.name || null,
    },
    copywriters, editors,
  };
}

// ---------- Google Sheet: copywriter-assigned scripts ----------
// Sheet must be shared "Anyone with the link can view". One tab per month ("December 2026").
// Copywriter = last segment of the Name cell:  "idea | V1 - Main | Vishnu - ARAT - Samridhi-PPP"
// Rules: rows whose name contains "cut" are skipped; if a V#-version exists it must be "Main".
function parseCsv(t) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
// Reads one tab as rows. With GOOGLE_SERVICE_ACCOUNT_FILE: private sheets via the Sheets API.
// Without it: sheets shared as "anyone with the link" via the public CSV endpoint.
let gToken = { v: '', exp: 0 };
async function googleToken() {
  if (gToken.v && Date.now() < gToken.exp - 60000) return gToken.v;
  const key = JSON.parse(fs.readFileSync(path.resolve(__dirname, CFG.saFile), 'utf8'));
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = require('crypto').createSign('RSA-SHA256').update(head).sign(key.private_key, 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${head}.${sig}` });
  const j = await r.json(); if (!r.ok) throw new Error('Google auth failed: ' + (j.error_description || j.error));
  gToken = { v: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return gToken.v;
}
async function fetchRows(sheetId, tab) {
  if (CFG.saFile) {
    const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent("'" + tab.replace(/'/g, "''") + "'")}?majorDimension=ROWS`, { headers: { Authorization: 'Bearer ' + await googleToken() } });
    if (r.status === 403 || r.status === 401) throw new Error('No access to the sheet — add the service account email as a Viewer');
    if (!r.ok) return [];
    return (await r.json()).values || [];
  }
  const r = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&headers=0&${/^gid:\d+$/.test(tab) ? 'gid=' + tab.slice(4) : tab ? 'sheet=' + encodeURIComponent(tab) : 'gid=0'}`);
  if (r.status === 401 || r.status === 403) throw new Error('Sheet is private — add a service account (GOOGLE_SERVICE_ACCOUNT_FILE) or share it by link');
  return r.ok ? parseCsv(await r.text()) : [];
}
const tabName = k => `${new Date(+k.slice(0, 4), +k.slice(5) - 1, 1).toLocaleString('en', { month: 'long' })} ${k.slice(0, 4)}`;
const nextKey = k => { const d = new Date(+k.slice(0, 4), +k.slice(5), 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const sheetCache = {};
async function sheetTab(id, k) {
  const name = tabName(k), ck = id + '|' + name, c = sheetCache[ck];
  if (c && Date.now() - c.at < CFG.cacheSec * 1000) return c.rows;
  let rows = [];
  {
    const all = await fetchRows(id, name);
    const hi = all.slice(0, 5).findIndex(x => x.some(v => String(v).trim().toLowerCase() === 'name') && x.some(v => /^(upload )?dates?$/i.test(String(v).trim())));
    if (hi >= 0) {
      const H = all[hi].map(v => String(v).trim().toLowerCase()), col = n => H.indexOf(n);
      const [cN, cD, cE, cM, cA, cL] = [col('name'), H.findIndex(v => v === 'date' || v === 'upload dates' || v === 'upload date'), col('editor'), col('meta status'), col('approval'), col('link')];
      const [cAd, cAc] = [col('meta ad id'), col('meta adaccountid')], digits = v => String(v || '').replace(/\D/g, '');
      const cT = col('type');
      rows = all.slice(hi + 1).filter(x => x[cN]).map(x => ({ name: x[cN], type: cT >= 0 ? String(x[cT] || '').trim() : '', date: x[cD] || '', editor: (x[cE] || '').trim(), meta: x[cM] || '', approval: x[cA] || '', link: x[cL] || '', adId: digits(x[cAd]), acct: digits(x[cAc]) }));
    }
  }
  sheetCache[ck] = { at: Date.now(), rows };
  return rows;
}
function parseDate(s) { // dd-mm-yy | d-m-yyyy | dd/mm/yyyy
  const MN = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const t = String(s).trim().match(/^(\d{1,2})[-/. ]+([A-Za-z]{3,9})[-/. ]+(\d{2,4})/);
  if (t && MN.indexOf(t[2].slice(0, 3).toLowerCase()) >= 0) { const y = +t[3] < 100 ? 2000 + +t[3] : +t[3]; return new Date(y, MN.indexOf(t[2].slice(0, 3).toLowerCase()), +t[1]).getTime(); }
  const m = String(s).trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/); if (!m) return null;
  const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(y, +m[2] - 1, +m[1]).getTime();
}
async function sheetRangeRows(id, s, e) {
  const seen = new Set(), out = [], keys = [];
  for (let cur = monthKey(s), last = monthKey(e - 1); ; cur = nextKey(cur)) { keys.push(cur); if (cur === last) break; }
  keys.push(nextKey(keys[keys.length - 1])); // rows are sometimes filed in the next month's tab
  const tabs = await Promise.all(keys.map(t => sheetTab(id, t)));
  for (const r of tabs.flat()) {
    const d = parseDate(r.date); if (d == null || d < s || d >= e) continue;
    const key = r.link + '|' + r.name; if (seen.has(key)) continue; seen.add(key);
    out.push({ ...r, ts: d });
  }
  return out;
}
// ---------- Sources ----------
// COPYWRITERS  <- Ad tracker sheet (EDITOR_SHEET_ID / EDITOR_TABS): column D "Script By", column A date.
// EDITORS      <- Foreign AI Creatives sheet (SHEET_ID, monthly tabs): column "Editor", column "Date",
//                 only videos whose name says "Main" (anything with "cut" is skipped).
const firstWord = x => String(x).trim().toLowerCase().split(/\s+/)[0];
const matchCopywriter = tok => { const f = firstWord(tok); return ROSTER.copywriters.find(n => { const r = firstWord(n); return r === f || (f.length >= 4 && (f.startsWith(r) || r.startsWith(f))); }); }; // tolerates 'Fatimah'
const matchEditor = tok => ROSTER.editors.find(n => firstWord(n) === firstWord(tok)); // exact: 'Yashika' is not 'Yash'
// People found in the sheets who are not on the roster are added automatically (first name, tidied).
const extraName = tok => { const w = String(tok).trim().split(/[\s,.&]+/)[0]; if (!w || EXCLUDE.includes(w.toLowerCase()) || w.length < 2 || w.length > 20 || /[_\d@/|:]/.test(w) || /^(na|n\/a|unassigned|none|tbd|ai|ugc|f|not|no|yes|pending|hold|blocked|done|completed|ok|and|the)$/i.test(w)) return null; return w[0].toUpperCase() + w.slice(1).toLowerCase(); };
const copyName = tok => matchCopywriter(tok) || extraName(tok);
const isCompleted = st => /^(completed|done)$/i.test(String(st).trim());
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

const trackerCache = {};
async function trackerRows() {
  const key = CFG.editorTabs.join(','), c = trackerCache[key];
  if (c && Date.now() - c.at < CFG.cacheSec * 1000) return c.rows;
  let rows = [];
  for (const tab of CFG.editorTabs) { // every tab: copywriter = "Script By" column (found by header), date = column A
    const all = await fetchRows(CFG.editorSheetId, tab);
    const hr = all.slice(0, 5).findIndex(x => x.some(v => /^script by$/i.test(String(v).trim())));
    if (hr < 0) continue;
    const H = all[hr].map(v => String(v).trim().toLowerCase()), col = (...n) => H.findIndex(v => n.includes(v));
    const [cB, cN, cS, cE] = [col('script by'), col('ad name'), col('status', 'progress'), col('editor')];
    const inHouseTab = /^(in-?house|ugc)/i.test(tab); // inhouse creatives (AT) and UGC-Ishita are in-house tabs
    const src = /^store/i.test(tab) ? 'Store' : /^ugc/i.test(tab) ? 'UGC' : /^in-?house/i.test(tab) ? 'InHouse' : (tab.match(/\(([^)]+)\)\s*$/) || [, tab])[1];
    rows = rows.concat(all.slice(hr + 1).filter(x => String(x[cB] || '').trim()).map(x => ({
      scriptBy: String(x[cB]).trim(), editor: String(x[cE] || '').trim(), name: String(x[cN] || '').trim(), status: String(x[cS] || '').trim(), date: parseDate(x[0] || ''), tab, src, cls: inHouseTab || /ugc|trybe/i.test(String(x[cN] || '')) ? 'IN HOUSE' : 'AI',
    })));
  }
  if (CFG.ugcSheetId) { // UGC sheet: every unique video (not a cut / V2+) is one in-house script; writer comes from the video name, editor from column D
    try {
      const known = new Set([...ROSTER.copywriters.map(firstWord), ...rows.map(r => firstWord(r.scriptBy))].filter(k => k.length >= 4));
      const scriptWriter = await ugcScriptWriters();
      for (const r of await ugcAll()) {
        if (r.ts == null || isCutOrVersion(r.name)) continue;
        const w = scriptWriter(r.name, known) || ugcWriter(r.name, r.editor, known); if (!w) continue;
        rows.push({ scriptBy: w, editor: r.editor, name: r.name, status: 'Completed', date: r.ts, tab: 'UGC sheet', src: 'UGC Sheet', cls: 'IN HOUSE' });
      }
    } catch (err) { rows.ugcError = err.message; }
  }
  trackerCache[key] = { at: Date.now(), rows };
  return rows;
}
async function applyCopywriters(data, s, e) {
  const rows = await trackerRows(), weeks = weeksOf(s, e);
  const wIdx = ts => weeks.findIndex(w => ts >= w.from && ts < w.to);
  const by = {}, ignored = {}, csrc = ['AI', 'IN HOUSE'];
  for (const r of rows) {
    if (r.date == null || r.date < s || r.date >= e) continue;
    const cw = copyName(r.scriptBy);
    if (cw) (by[cw] ||= []).push(r); else bump(ignored, r.scriptBy.toLowerCase());
  }
  const everyone = new Set(rows.map(r => copyName(r.scriptBy)).filter(Boolean)); // anyone who has ever appeared, even with no scripts this month
  const cws = [...ROSTER.copywriters, ...[...everyone, ...Object.keys(by)].filter((n, i, a) => !ROSTER.copywriters.includes(n) && a.indexOf(n) === i)].map(name => {
    const arr = by[name] || [], done = arr.filter(r => isCompleted(r.status));
    return { name, extra: !ROSTER.copywriters.includes(name), scripts: arr.length, approved: done.length, approvalRate: pct(done.length, arr.length),
      bySource: Object.fromEntries(csrc.map(sc => [sc, arr.filter(r => r.cls === sc).length])),
      avgTurnaround: null, onTimeRate: null, totalViews: null, avgViews: null,
      weekly: weeks.map((_, wi) => arr.filter(r => wIdx(r.date) === wi).length),
      recent: arr.slice().sort((a, b) => a.date - b.date).map(r => ({ id: new Date(r.date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' · ' + r.tab, title: r.name, state: r.status || 'Not started', done: isCompleted(r.status), views: null })) };
  }).sort((a, b) => b.scripts - a.scripts);
  const o = data.overview;
  data.copywriters = cws; data.copySource = 'sheet'; data.copySources = csrc; data.copyIgnored = ignored;
  o.scripts = cws.reduce((a, c) => a + c.scripts, 0);
  o.activeCopywriters = cws.filter(c => c.scripts).length;
  o.weeklyScripts = weeks.map((_, wi) => cws.reduce((a, c) => a + c.weekly[wi], 0));
  o.completion = pct(cws.reduce((a, c) => a + c.approved, 0), o.scripts);
  o.topCopywriter = cws.slice().sort((a, b) => b.approved - a.approved)[0]?.name || null;
  for (const t of o.trend) t.scripts = rows.filter(r => r.date >= monthStart(t.month) && r.date < monthEnd(t.month) && copyName(r.scriptBy)).length;
  const p = o.trend[o.trend.length - 2];
  o.scriptsDelta = p && p.scripts ? Math.round(((o.scripts - p.scripts) / p.scripts) * 100) : null;
}

const isInHouse = r => /ugc|trybe/i.test(`${r.name} ${r.type || ''}`); // IN HOUSE = anything tagged ugc / trybe; every other video is AI
const isCutOrVersion = name => /\bcut\s*\d*/i.test(name) || /(^|[^a-z])cut\s*\d*|fullcut/i.test(name) || verOf(name) > 1 || /\bversions?\b/i.test(name); // anything that is not the unique Main video
const isMainVideo = name => /\bmain\b/i.test(name) && !/\bcut/i.test(name);
const SOURCES = () => [['Foreign', CFG.sheetId], ['Lumus', CFG.lumusSheetId], ['Store', CFG.storeSheetId, 'flat'], ['UGC', CFG.ugcSheetId, 'ugc']].filter(x => x[1]);
async function storeAll(id) { // one flat tab: [#, date, ad name, link, POC, Editor, Status]
  const ck = id + '|flat|' + CFG.storeTab, c = sheetCache[ck]; let rows;
  if (c && Date.now() - c.at < CFG.cacheSec * 1000) rows = c.rows;
  else {
    const all = await fetchRows(id, CFG.storeTab);
    const hi = all.slice(0, 5).findIndex(x => x.some(v => String(v).trim().toLowerCase() === 'editor'));
    rows = [];
    if (hi >= 0) {
      const H = all[hi].map(v => String(v).trim().toLowerCase()), cN = H.findIndex(v => /ad name/.test(v)), cE = H.indexOf('editor'), cL = H.findIndex(v => /link/.test(v)), cD = cN - 1, cP = H.indexOf('poc'), cS = H.indexOf('status');
      if (cN > 0) rows = all.slice(hi + 1).filter(x => x[cN]).map(x => ({ name: x[cN], date: x[cD] || '', editor: (x[cE] || '').trim(), poc: (x[cP] || '').trim(), status: (x[cS] || '').trim(), link: x[cL] || '' }));
    }
    sheetCache[ck] = { at: Date.now(), rows };
  }
  const seen = new Set(), out = [];
  for (const r of rows) {
    const key = r.link + '|' + r.name; if (seen.has(key)) continue; seen.add(key);
    out.push({ ...r, ts: parseDate(r.date) });
  }
  return out;
}
const ugcDate = v => { const t = String(v || '').trim(); return /^\d{1,2}[\/.-]\d{1,2}$/.test(t) ? parseDate(t + '/' + new Date().getFullYear()) : parseDate(t); }; // the sheet writes "17/12" with no year
async function ugcAll() { // UGC sheet: [Type, Angrez, Name, Editor (col D), …, Link, upload date]
  const id = CFG.ugcSheetId, ck = id + '|ugc|' + CFG.ugcTab, c = sheetCache[ck]; if (c && Date.now() - c.at < CFG.cacheSec * 1000) return c.rows;
  const all = await fetchRows(id, CFG.ugcTab), hi = all.slice(0, 5).findIndex(x => x.some(v => String(v).trim().toLowerCase() === 'name') && x.some(v => String(v).trim().toLowerCase() === 'editor'));
  const rows = [];
  if (hi >= 0) {
    const H = all[hi].map(v => String(v).trim().toLowerCase()), cN = H.indexOf('name'), cE = H.indexOf('editor'), cL = H.indexOf('link'), cD = cL >= 0 ? cL + 1 : -1, seen = new Set();
    for (const x of all.slice(hi + 1)) {
      const name = String(x[cN] || '').trim(); if (!name || /^static$/i.test(String(x[0] || '').trim())) continue; // videos only
      const key = (x[cL] || '') + '|' + name; if (seen.has(key)) continue; seen.add(key);
      rows.push({ name, editor: String(x[cE] || '').trim(), link: x[cL] || '', date: x[cD] || '', ts: ugcDate(x[cD]) });
    }
  }
  sheetCache[ck] = { at: Date.now(), rows }; return rows;
}
const scriptKey = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
async function ugcScriptWriters() { // script name (col I) -> writer (col O) from the UGC scripts sheet; the video name starts with the script name
  const none = () => null; if (!CFG.ugcScriptSheetId) return none;
  const ck = CFG.ugcScriptSheetId + '|ugcscripts|' + CFG.ugcScriptTab; let c = sheetCache[ck];
  if (!c || Date.now() - c.at > CFG.cacheSec * 1000) {
    const map = new Map();
    try {
      const all = await fetchRows(CFG.ugcScriptSheetId, CFG.ugcScriptTab);
      for (const x of all.slice(2)) { const k = scriptKey(x[8]), w = firstWord(String(x[14] || '')); if (k.length >= 3 && w) map.set(k, w[0].toUpperCase() + w.slice(1).toLowerCase()); }
    } catch (err) { console.error('UGC script sheet:', err.message); }
    c = sheetCache[ck] = { at: Date.now(), map };
  }
  return (videoName, known) => {
    const base = scriptKey(String(videoName).split('_')[0].replace(/v\d+$/i, ''));
    if (base.length < 5 || /^(ugc|video|cav|dual|static)/.test(base) && base.length < 8) return null; // too generic to identify one script
    let w = c.map.get(base); if (!w) for (const [k, v] of c.map) if (k.length >= 6 && base.length >= 6 && (k.startsWith(base) || base.startsWith(k))) { w = v; break; }
    if (!w) return null; const kn = [...known].find(k => k === w.toLowerCase() || w.toLowerCase().startsWith(k) || k.startsWith(w.toLowerCase())); return kn || w.toLowerCase();
  };
}
const ugcRangeRows = async (s, e) => (await ugcAll()).filter(r => r.ts != null && r.ts >= s && r.ts < e);
// The script writer sits in the video name (e.g. HannahSunUgcV1_Comeback_Samridhi-Ankit): the first known copywriter name that is not the editor.
function ugcWriter(name, editorTok, known) {
  const toks = String(name).split(/[^A-Za-z0-9]+/).filter(Boolean), ed = firstWord(editorTok || '');
  for (const t of toks) {
    const l = t.toLowerCase(); if (l === ed || l.length < 4) continue;
    const k = [...known].find(k => l === k || (l.length >= 4 && (l.startsWith(k) || k.startsWith(l))));
    if (k) return k;
  }
  return null;
}
async function storeRangeRows(id, s, e) { return (await storeAll(id)).filter(r => r.ts != null && r.ts >= s && r.ts < e); }
const editorVideos = k => editorVideosIn(monthStart(k), monthEnd(k));
async function editorVideosIn(s, e) { // Main videos dated in [s, e), with a roster editor, from every creatives sheet
  const out = [], extra = [], skipped = [], seen = [], ignored = {}, errors = [];
  const parts = await Promise.all(SOURCES().map(async ([src, id, kind]) => { try { return [src, id, kind, await (kind === 'flat' ? storeRangeRows(id, s, e) : kind === 'ugc' ? ugcRangeRows(s, e) : sheetRangeRows(id, s, e))]; } catch (err) { errors.push(src + ': ' + err.message); return null; } }));
  for (const part of parts) {
    if (!part) continue; const [src, id, kind, list] = part;
    {
      for (const r of list) {
        const ed = matchEditor(r.editor) || extraName(r.editor);
        if (!ed) { if (isMainVideo(r.name) || isCutOrVersion(r.name)) bump(ignored, firstWord(r.editor) || '(blank)'); continue; }
        const cls = kind === 'ugc' || isInHouse(r) ? 'IN HOUSE' : 'AI'; seen.push({ ed, src });
        if (cls === 'IN HOUSE' ? !isCutOrVersion(r.name) : isMainVideo(r.name)) out.push({ ...r, ed, src, cls }); // unique video (AI: Main; IN HOUSE: any ugc / trybe video that is not a cut or version)
        else if (isCutOrVersion(r.name) && (cls === 'IN HOUSE' || !/\bmain\b/i.test(r.name) || /\bcut/i.test(r.name))) extra.push({ ...r, ed, src, cls }); // cut1, cut2 … and any V2 / "version" row
        else skipped.push({ ...r, ed, src, cls }); // in the sheet for this editor, but neither a Main video nor a cut / version (not counted - shown so nothing is silent)
      }
    }
  }
  if (errors.length === SOURCES().length) throw new Error(errors.join(' · '));
  return { out, extra, skipped, seen, ignored, errors };
}
const verOf = name => { const m = String(name).match(/\|\s*v(\d+)\b/i) || String(name).match(/[A-Za-z]V(\d+)_/) || String(name).match(/_v(\d+)(?=_|\s|$)/i) || String(name).match(/\bv(\d+)\b/i); return m ? +m[1] : 1; }; // 'X | V2 - Main | ...' -> 2; no marker -> 1
// ---- Script -> video verification ----
// A tracker script counts as "made" only when a Main video exists whose final name (a) carries the script's ad name,
// (b) has the Main tag (not a cut), (c) names the copywriter who wrote it and (d) names the editor who made it.
const NOISE = new Set('at nfd whp msat lumus lms ppp wh mm arat sm ai the a of in on and to'.split(' '));
const nameToks = n => String(n).toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 1 && !NOISE.has(t));
const squash = n => String(n).toLowerCase().replace(/[^a-z0-9]/g, '');
const PLATFORM_SHEETS = { AT: ['Foreign'], LUMUS: ['Lumus'], Store: ['Store'], UGC: ['Foreign', 'Lumus'], InHouse: ['Foreign', 'Lumus'], 'UGC Sheet': ['UGC'] }; // tracker tab -> creatives sheet(s) its videos land in
function verifyScript(row, videos) {
  const toks = nameToks(row.name); if (!toks.length) return null; // a one-word name (e.g. Anniversary_NFD) is allowed: the copywriter + editor checks below carry the match
  const cw = firstWord(row.cwRaw || row.cw), ed = firstWord(row.ed);
  let best = null;
  for (const v of videos) {
    if (v.ed !== row.ed || !(PLATFORM_SHEETS[row.src] || []).includes(v.src)) continue;
    const full = squash(v.name), hit = toks.filter(t => full.includes(t)).length, score = hit / toks.length;
    if (score < 0.75 || hit < Math.min(2, toks.length)) continue;
    const text = String(v.name).toLowerCase(), tail = text.slice(text.indexOf('|') + 1);
    if (!tail.includes(ed) || !(cw && tail.includes(cw))) continue; // final name must carry the editor and the copywriter
    if (!best || score > best.score) best = { score, v };
  }
  return best && { name: best.v.name, date: dayStr(best.v.ts), ts: best.v.ts, source: best.v.src, version: verOf(best.v.name), folder: driveId(best.v.link), main: /\bmain\b/i.test(best.v.name) };
}

// ---------- Video duration (Main videos only) ----------
// The Link column is a Drive folder holding the same video in three shapes (landscape / portrait / square).
// One file is opened with HTTP Range requests and the duration is read from its MP4 header (mvhd) - nothing is downloaded in full.
const driveId = u => (String(u || '').match(/(?:folders\/|[?&]id=|\/d\/)([\w-]{20,})/) || [])[1] || '';
const DUR_FILE = process.env.VERCEL ? '/tmp/.duration-cache.json' : path.join(__dirname, '.duration-cache.json'); // Vercel's disk is read-only except /tmp
let durCache = {}; try { durCache = JSON.parse(fs.readFileSync(DUR_FILE, 'utf8')); } catch {}
function mp4Seconds(buf) { // walk the boxes of a buffer, return seconds from moov/mvhd or null
  const walk = (o, end) => {
    while (o + 8 <= end) {
      let sz = buf.readUInt32BE(o); const t = buf.toString('latin1', o + 4, o + 8); let hs = 8;
      if (sz === 1) { if (o + 16 > end) return null; sz = Number(buf.readBigUInt64BE(o + 8)); hs = 16; }
      if (t === 'mvhd') { const v = buf[o + hs]; const ts = buf.readUInt32BE(o + hs + (v ? 20 : 12)); const du = v ? Number(buf.readBigUInt64BE(o + hs + 24)) : buf.readUInt32BE(o + hs + 16); return ts ? du / ts : null; }
      if (t === 'moov') { const r = walk(o + hs, Math.min(end, o + sz)); if (r != null) return r; }
      if (!sz) break; o += sz;
    }
    return null;
  };
  return walk(0, buf.length);
}
async function rangeGet(fileId, range) {
  const r = await fetch(`https://drive.usercontent.google.com/download?id=${fileId}&export=download&confirm=t`, { headers: { Range: `bytes=${range}` }, redirect: 'follow' });
  if (!r.ok && r.status !== 206) throw new Error('Drive returned ' + r.status);
  const total = +((r.headers.get('content-range') || '').split('/')[1] || 0);
  return { buf: Buffer.from(await r.arrayBuffer()), total };
}
async function videoDuration(folderId) {
  if (!folderId) return { error: 'no link' };
  const c = durCache[folderId]; if (c && c.seconds != null) return c;
  try {
    const html = await (await fetch('https://drive.google.com/embeddedfolderview?id=' + folderId)).text();
    const files = [...html.matchAll(/id="entry-([\w-]+)"[\s\S]*?flip-entry-title">([^<]+)</g)].map(m => ({ id: m[1], name: m[2] })).filter(f => /\.(mp4|mov|m4v)$/i.test(f.name));
    if (!files.length) return { error: 'no video file in the folder' };
    const f = files.find(x => /portrait/i.test(x.name)) || files[0]; // any one shape is enough: they have the same length
    // Walk the top-level MP4 boxes with tiny range reads (large files are slow to open, so never read much): jump over mdat, read only moov.
    let head = (await rangeGet(f.id, '0-65535')).buf, sec = null;
    const at = async (o, n) => (o + n <= head.length ? head.subarray(o, o + n) : (await rangeGet(f.id, `${o}-${o + n - 1}`)).buf);
    for (let o = 0, hops = 0; sec == null && hops < 8; hops++) {
      const h = await at(o, 16); if (h.length < 8) break;
      let sz = h.readUInt32BE(0); const t = h.toString('latin1', 4, 8); if (sz === 1 && h.length >= 16) sz = Number(h.readBigUInt64BE(8));
      if (t === 'moov') { if (sz > 16 * 1024 * 1024) break; const m = await at(o, sz); sec = mp4Seconds(m); break; }
      if (!sz) break; o += sz;
    }
    if (sec == null) return { error: 'could not read the video header' };
    const out = { seconds: Math.round(sec * 10) / 10, file: f.name }; durCache[folderId] = out;
    try { fs.writeFileSync(DUR_FILE, JSON.stringify(durCache)); } catch {}
    return out;
  } catch (err) { return { error: err.message + (err.cause ? ': ' + err.cause.message : '') }; }
}
const dayStr = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
async function applyEditors(data, s, e) {
  const weeks = weeksOf(s, e), wIdx = ts => weeks.findIndex(w => ts >= w.from && ts < w.to);
  const { out, extra, skipped, seen, ignored, errors } = await editorVideosIn(s, e), o = data.overview;
  const pool = (await editorVideosIn(s - 60 * 864e5, e)).out; // wider window: a script assigned now may have been made a few weeks earlier/later
  // Assigned = scripts handed to an editor in the ad tracker (AT, LUMUS, Store Global), by the tracker's own date + Editor column
  const assigned = [], plats = [];
  if (CFG.editorSheetId) for (const r of await trackerRows()) {
    if (!plats.includes(r.src)) plats.push(r.src);
    if (r.date == null || r.date >= e || r.date < s - 60 * 864e5) continue;
    const early = r.date < s; // assigned before the dates: only kept when its video was delivered inside them
    const ed = matchEditor(r.editor) || extraName(r.editor), cw = copyName(r.scriptBy);
    if (!ed) continue;
    const a = { ed, cw: cw || firstWord(r.scriptBy) || '(unknown)', cwRaw: r.scriptBy, src: r.src, name: r.name, ts: r.date, status: r.status, cls: r.cls };
    a.made = verifyScript(a, pool); a.trackerDone = isCompleted(r.status);
    if (early) { if (!(a.made && a.made.ts >= s)) continue; a.carry = true; }
    assigned.push(a);
  }
  const srcs = ['AI', 'IN HOUSE'];
  { // how the delivered videos relate to the tracker scripts (shown on the Overview)
    const key = (n, ts, src) => `${n}|${ts}|${src}`, inRange = new Set(out.map(r => key(r.name, r.ts, r.src))), hit = new Map();
    for (const x of assigned) if (x.made) { const k = key(x.made.name, x.made.ts, x.made.source); if (inRange.has(k) && !hit.has(k)) hit.set(k, x.carry ? 'earlier' : 'assigned'); }
    const rest = out.filter(r => !hit.has(key(r.name, r.ts, r.src)));
    o.videoBreakdown = { total: out.length, fromAssigned: [...hit.values()].filter(v => v === 'assigned').length, fromEarlier: [...hit.values()].filter(v => v === 'earlier').length,
      extraVersions: rest.filter(r => verOf(r.name) > 1).length, noScript: rest.filter(r => verOf(r.name) <= 1).length };
    const ns = rest.filter(r => verOf(r.name) <= 1); o.videoBreakdown.noScriptBySheet = {}; for (const r of ns) bump(o.videoBreakdown.noScriptBySheet, r.src);
    o.videoBreakdown.noScriptList = ns.map(r => ({ date: dayStr(r.ts), sheet: r.src, editor: r.ed, cls: r.cls, name: r.name })).sort((x, y) => x.sheet < y.sheet ? -1 : x.sheet > y.sheet ? 1 : x.date < y.date ? -1 : 1);
  }
  // roster editors always show; others only when they made videos this month
  const known = new Set([...out, ...extra, ...assigned].map(r => r.ed));
  data.editors = [...ROSTER.editors, ...[...known].filter(n => !ROSTER.editors.includes(n))].map(name => {
    const arr = out.filter(r => r.ed === name);
    const mine = assigned.filter(r => r.ed === name), byCw = {};
    for (const r of mine) { const c = byCw[r.cw] ||= { n: 0, by: Object.fromEntries(plats.map(p => [p, 0])) }; c.n++; c.by[r.src]++; }
    const ex = extra.filter(r => r.ed === name), orig = arr.length, v2 = 0, // every Main video is unique, even 'V2 - Main'
       done = mine.filter(r => r.made || r.trackerDone).length;
    return { name, extra: !ROSTER.editors.includes(name), videos: orig + v2 + ex.length, assigned: mine.length, completed: done, pending: mine.length - done, original: orig, versions: v2 + ex.length, cuts: ex.filter(r => /\bcut/i.test(r.name)).length, mainVersions: v2,
      assignedList: mine.map(r => ({ date: dayStr(r.ts), copywriter: r.cw, platform: r.src, cls: r.cls || 'AI', name: r.name, status: r.status, made: r.made || null, trackerDone: !!r.trackerDone, carry: !!r.carry })).sort((a, b) => a.date < b.date ? -1 : 1),
      audit: (() => { const rows = seen.filter(x => x.ed === name).length, sk = skipped.filter(r => r.ed === name), counted = arr.length + ex.length;
        const bySheet = {}; for (const r of arr) (bySheet[r.src] ||= { unique: 0, cuts: 0 }).unique++; for (const r of ex) (bySheet[r.src] ||= { unique: 0, cuts: 0 }).cuts++;
        return { sheetRows: rows, counted, skipped: sk.map(r => ({ date: dayStr(r.ts), source: r.src, name: r.name })), ok: rows === counted + sk.length, bySheet,
          list: [...arr.map(r => ({ r, t: 'Unique' })), ...ex.map(r => ({ r, t: 'Cut / version' }))].map(({ r, t }) => ({ date: dayStr(r.ts), source: r.src, cls: r.cls, folder: driveId(r.link), type: t, name: r.name })).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0) }; })(),
      madeList: arr.map(r => ({ date: dayStr(r.ts), source: r.src, name: r.name, version: verOf(r.name) })).sort((a, b) => a.date < b.date ? -1 : 1),
      assignedByPlatform: plats.map(p => ({ platform: p, n: mine.filter(r => r.src === p).length })),
      assignedBy: Object.entries(byCw).map(([copywriter, c]) => ({ copywriter, ...c })).sort((a, b) => b.n - a.n), weekly: weeks.map((_, wi) => arr.filter(r => wIdx(r.ts) === wi).length),
      bySource: Object.fromEntries(srcs.map(sc => [sc, arr.filter(r => r.cls === sc).length])), // unique (Main) videos only; cuts are under version/cuts
      avgTurnaround: null, onTimeRate: null, inProgress: null, avgViews: null };
  }).sort((a, b) => b.videos - a.videos);
  data.assignPlatforms = plats;
  data._creatives = out;
  { const au = data.editors.map(x => x.audit); data.editorAudit = { rows: au.reduce((t, x) => t + x.sheetRows, 0), counted: au.reduce((t, x) => t + x.counted, 0), skipped: au.reduce((t, x) => t + x.skipped.length, 0), ok: au.every(x => x.ok) };
    if (!data.editorAudit.ok) data.warning = [data.warning, 'Editors: some sheet rows were not accounted for'].filter(Boolean).join(' · '); }
  data.editorSource = 'sheet'; data.editorIgnored = ignored; data.editorSources = srcs;
  if (errors.length) data.warning = [data.warning, 'Editors: ' + errors.join(' · ')].filter(Boolean).join(' · ');
  const uniq = out, verTotal = extra.length;
  o.videos = uniq.length;
  o.activeEditors = data.editors.filter(e => e.videos).length;
  o.weeklyVideos = weeks.map((_, wi) => data.editors.reduce((a, e) => a + e.weekly[wi], 0));
  o.topEditor = data.editors[0] && data.editors[0].videos ? data.editors[0].name : null;
  o.avgTurnaround = null; o.onTimeRate = null;
  const busy = o.weeklyVideos.indexOf(Math.max(...o.weeklyVideos));
  data.editorSummary = {
    total: o.videos, bySource: Object.fromEntries(srcs.map(sc => [sc, uniq.filter(r => r.cls === sc).length])), versions: verTotal, versionsBy: Object.fromEntries(srcs.map(sc => [sc, extra.filter(r => r.cls === sc).length])), all: o.videos + verTotal,
    active: o.activeEditors, avgPerEditor: o.activeEditors ? r1(o.videos / o.activeEditors) : 0,
    top: data.editors.slice(0, 3).filter(e => e.videos).map(e => ({ name: e.name, videos: e.videos })),
    busiestWeek: o.videos ? { label: weeks[busy].label, range: weeks[busy].range, videos: o.weeklyVideos[busy] } : null,
  };
  for (const t of o.trend) { const u = (await editorVideos(t.month)).out; t.videos = u.length; t.ai = u.filter(r => r.cls === 'AI').length; t.inhouse = u.filter(r => r.cls === 'IN HOUSE').length; }
  const p = o.trend[o.trend.length - 2];
  o.videosDelta = p && p.videos ? Math.round(((o.videos - p.videos) / p.videos) * 100) : null;
}

// ---------- Meta Ads performance ----------
// Each creative row in the sheets carries a "Meta Ad ID" + "Meta AdAccountID". We read those ads' insights from the
// Marketing API and credit the spend/results to the editor (sheet column) and copywriter (from the creative name).
const META_ON = !!CFG.metaToken;
const hash = str => { let h = 2166136261; for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; };
function demoInsight(adId) { // deterministic placeholder numbers, only used when META_ACCESS_TOKEN is not set
  const a = hash(adId), b = hash(adId + 'b'), c = hash(adId + 'c');
  const spend = Math.round((15 + a * a * 900) * 100) / 100, impressions = Math.round(spend * (90 + b * 120)), clicks = Math.round(impressions * (0.004 + c * 0.014));
  const results = Math.round(clicks * (b < 0.18 ? 0 : 0.01 + c * 0.1));
  return { spend, impressions, clicks, results };
}
const metaCache = {};
async function metaInsights(accounts, since, until, wanted) {
  const key = [accounts.join(), since, until].join('|'), c = metaCache[key];
  if (c && Date.now() - c.at < 10 * 60 * 1000) return c.map;
  const map = {};
  for (const acct of accounts) {
    const range = encodeURIComponent(JSON.stringify({ since, until }));
    let u = `https://graph.facebook.com/${CFG.metaVersion}/act_${acct}/insights?level=ad&fields=ad_id,spend,impressions,inline_link_clicks,actions&time_range=${range}&limit=500&access_token=${encodeURIComponent(CFG.metaToken)}`;
    for (let page = 0; u && page < 40; page++) {
      const r = await fetch(u), j = await r.json();
      if (!r.ok) throw new Error(`Meta ${acct}: ${j.error?.message || r.status}`);
      for (const row of j.data || []) {
        if (!wanted.has(row.ad_id)) continue;
        const acts = Object.fromEntries((row.actions || []).map(a => [a.action_type, +a.value]));
        const type = CFG.metaResult.find(t => acts[t] != null);
        map[row.ad_id] = { spend: +row.spend || 0, impressions: +row.impressions || 0, clicks: +row.inline_link_clicks || 0, results: type ? acts[type] : 0 };
      }
      u = j.paging?.next || null;
    }
  }
  metaCache[key] = { at: Date.now(), map };
  return map;
}
function creativeCopywriter(name) { // "idea | V1 - Main | Editor - ARAT - Copywriter-PPP" or UGC_..._Copywriter-Editor
  const parts = name.split('|').map(x => x.trim());
  const tok = parts.length >= 2 ? parts[parts.length - 1].replace(/[-_\s]*PPP.*$/i, '').split(/\s+-\s+|_/).pop()
    : /^ugc/i.test(name) ? name.replace(/_full\s*$/i, '').split('_').pop().split('-')[0] : '';
  return tok ? copyName(tok) : null;
}
function perfStats(ads, target) {
  const sum = k => ads.reduce((a, x) => a + (x[k] || 0), 0);
  const spend = sum('spend'), impressions = sum('impressions'), clicks = sum('clicks'), results = sum('results');
  const winners = target ? ads.filter(x => x.results > 0 && x.spend / x.results <= target).length : 0;
  return { ads: ads.length, spent: ads.filter(x => x.spend > 0).length, spend: Math.round(spend * 100) / 100, impressions, clicks, results,
    ctr: impressions ? Math.round((clicks / impressions) * 10000) / 100 : 0, cpc: clicks ? Math.round((spend / clicks) * 100) / 100 : 0,
    cpm: impressions ? Math.round((spend / impressions) * 100000) / 100 : 0, cpa: results ? Math.round((spend / results) * 100) / 100 : null,
    winners, winRate: ads.length ? pct(winners, ads.length) : 0 };
}
async function applyMeta(data, s, e, out) {
  const weeks = weeksOf(s, e), wIdx = ts => weeks.findIndex(w => ts >= w.from && ts < w.to);
  const withId = out.filter(r => r.adId), seen = new Set(), creatives = [];
  for (const r of withId) { if (seen.has(r.adId)) continue; seen.add(r.adId); creatives.push(r); }
  const ymd = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const since = ymd(s), until = ymd(Math.min(e - DAY, Date.now()));
  const accounts = [...new Set([...creatives.map(r => r.acct).filter(Boolean), ...CFG.metaAccounts])];
  let ins = {};
  if (META_ON) { try { ins = await metaInsights(accounts, since, until > since ? until : since, new Set(creatives.map(r => r.adId))); } catch (err) { data.warning = [data.warning, err.message].filter(Boolean).join(' · '); } }
  else for (const r of creatives) ins[r.adId] = demoInsight(r.adId);
  const ads = creatives.filter(r => ins[r.adId]).map(r => ({ id: r.adId, name: r.name.split('|')[0].trim(), full: r.name, editor: r.ed, copywriter: creativeCopywriter(r.name), source: r.src, week: wIdx(r.ts), ...ins[r.adId] }));
  const cpas = ads.filter(a => a.results > 0).map(a => a.spend / a.results).sort((a, b) => a - b);
  const target = CFG.metaTargetCpa || (cpas.length ? cpas[Math.floor(cpas.length / 2)] : 0);
  const group = key => { const g = {}; for (const a of ads) if (a[key]) (g[a[key]] ||= []).push(a); return Object.fromEntries(Object.entries(g).map(([n, arr]) => [n, perfStats(arr, target)])); };
  const byEditor = group('editor'), byCopywriter = group('copywriter');
  for (const e of data.editors) e.perf = byEditor[e.name] || perfStats([], target);
  for (const c of data.copywriters || []) c.perf = byCopywriter[c.name] || perfStats([], target);
  data.meta = {
    live: META_ON, currency: process.env.META_CURRENCY || 'USD', since, until, accounts: accounts.length, target: Math.round(target * 100) / 100, targetFixed: !!CFG.metaTargetCpa,
    totals: perfStats(ads, target), creatives: creatives.length, missingAdId: out.length - withId.length,
    weekly: weeks.map((w, wi) => { const a = ads.filter(x => x.week === wi); return { label: w.label, range: w.range, spend: Math.round(a.reduce((s, x) => s + x.spend, 0)), results: a.reduce((s, x) => s + x.results, 0), ads: a.length }; }),
    topAds: ads.slice().sort((a, b) => b.spend - a.spend).slice(0, 40).map(a => ({ id: a.id, name: a.name, editor: a.editor, copywriter: a.copywriter, source: a.source, spend: Math.round(a.spend * 100) / 100, impressions: a.impressions, clicks: a.clicks, results: a.results,
      ctr: a.impressions ? Math.round((a.clicks / a.impressions) * 10000) / 100 : 0, cpa: a.results ? Math.round((a.spend / a.results) * 100) / 100 : null, win: !!(target && a.results > 0 && a.spend / a.results <= target) })),
  };
}

// ---------- cache + http ----------
let cache = { at: 0, issues: null, error: null };
async function getIssues(force) {
  if (!force && cache.issues && Date.now() - cache.at < CFG.cacheSec * 1000) return cache.issues;
  try {
    cache = { at: Date.now(), issues: DEMO ? demoIssues() : await fetchYouTrack(), error: null };
  } catch (err) {
    if (cache.issues) { cache.error = err.message; return cache.issues; }
    throw err;
  }
  return cache.issues;
}


// ---------- Speed: serve cached sheet data instantly, refresh it in the background ----------
// A sheet read is ~1-2 s. After the first load nothing a user does (changing the date filter) waits on Google any more:
// expired entries are served as they are while a refresh runs, and a timer keeps every month tab warm.
const swrStore = {}, swrBusy = {};
function swr(fn, keyFn) {
  return (...a) => {
    const k = fn.name + '|' + keyFn(...a), c = swrStore[k];
    const load = () => swrBusy[k] ||= fn(...a).then(v => { swrStore[k] = { at: Date.now(), v }; delete swrBusy[k]; return v; }, err => { delete swrBusy[k]; throw err; });
    if (c) { if (Date.now() - c.at >= CFG.cacheSec * 1000) load().catch(() => {}); return Promise.resolve(c.v); }
    return load();
  };
}
sheetTab = swr(sheetTab, (id, k) => id + k); trackerRows = swr(trackerRows, () => ''); storeAll = swr(storeAll, id => id); ugcAll = swr(ugcAll, () => '');
const clearSwr = () => { for (const k of Object.keys(swrStore)) delete swrStore[k]; };
async function warmUp() {
  const t0 = Date.now(), keys = []; let k = monthKey(Date.now());
  for (let i = 0; i < 12; i++) { keys.push(k); const d = new Date(+k.slice(0, 4), +k.slice(5) - 2, 1); k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
  keys.push(nextKey(monthKey(Date.now())));
  const jobs = [];
  for (const id of [CFG.sheetId, CFG.lumusSheetId].filter(Boolean)) for (const m of keys) jobs.push(sheetTab(id, m));
  if (CFG.storeSheetId) jobs.push(storeAll(CFG.storeSheetId));
  if (CFG.ugcSheetId) jobs.push(ugcAll());
  if (CFG.editorSheetId) jobs.push(trackerRows());
  await Promise.allSettled(jobs); return Date.now() - t0;
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const requestHandler = async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/api/duration') { json(200, await videoDuration(u.searchParams.get('id') || '')); return; }
  if (u.pathname === '/api/data') {
    try {
      if (u.searchParams.get('refresh') === '1') { for (const k of Object.keys(sheetCache)) delete sheetCache[k]; for (const k of Object.keys(trackerCache)) delete trackerCache[k]; clearSwr(); await warmUp(); } // Sync button = re-read the sheets
      const issues = await getIssues(u.searchParams.get('refresh') === '1');
      // Period: ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive), or ?month=YYYY-MM, or the current month.
      const dayMs = v => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null; };
      const isoDay = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
      const f = dayMs(u.searchParams.get('from')), tt = dayMs(u.searchParams.get('to'));
      let s, e, month;
      if (f != null && tt != null && tt >= f) {
        const td = new Date(tt); s = f; e = new Date(td.getFullYear(), td.getMonth(), td.getDate() + 1).getTime(); month = monthKey(e - 1);
        if (e - s > 400 * DAY) return json(400, { error: 'Date range too long (max ~13 months)' });
      } else {
        month = /^\d{4}-\d{2}$/.test(u.searchParams.get('month') || '') ? u.searchParams.get('month') : monthKey(Date.now());
        s = monthStart(month); e = monthEnd(month);
      }
      const data = { demo: DEMO, source: DEMO ? 'Demo data' : CFG.url, syncedAt: cache.at, warning: cache.error, ...aggregate(issues, month, s, e), range: { from: isoDay(s), to: isoDay(e - DAY) } };
      if (CFG.editorSheetId) { try { await applyCopywriters(data, s, e); } catch (err) { data.warning = 'Copywriters: ' + err.message; } }
      if (CFG.sheetId || CFG.lumusSheetId) { try { await applyEditors(data, s, e); } catch (err) { data.warning = [data.warning, 'Editors: ' + err.message].filter(Boolean).join(' · '); } }
      if (process.env.META_ENABLED === '1' && data.editorSource === 'sheet' && data._creatives) { try { await applyMeta(data, s, e, data._creatives); } catch (err) { data.warning = [data.warning, 'Meta: ' + err.message].filter(Boolean).join(' · '); } }
      delete data._creatives;
      return json(200, data);
    } catch (err) { return json(502, { error: err.message }); }
  }
  const file = path.join(__dirname, 'public', u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
};
const server = http.createServer(requestHandler);
if (require.main === module) server.listen(CFG.port, () => {
  console.log(`Editor Dashboard → http://localhost:${CFG.port}  (${DEMO ? 'DEMO data — add .env to connect YouTrack' : 'YouTrack: ' + CFG.url})`);
  warmUp().then(ms => console.log(`Sheets warmed in ${(ms / 1000).toFixed(1)}s`));
  setInterval(() => warmUp().catch(() => {}), 60000).unref(); // keeps every sheet fresh in the background
});

module.exports = { parseCsv, parseDate, isMainVideo, requestHandler };
