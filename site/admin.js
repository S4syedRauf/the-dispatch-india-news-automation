// Staff page. All text from the database is placed with textContent or input values, never as HTML.
export const ADMIN_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Newsdesk</title>
<style>body{font:16px sans-serif;max-width:760px;margin:auto;padding:12px}input,textarea,select,button{font:16px sans-serif;padding:10px;width:100%;box-sizing:border-box;margin:3px 0}
.row{display:flex;gap:6px}.card{border:1px solid #bbb;border-radius:8px;padding:10px;margin:12px 0}input[type=checkbox]{width:auto}.note{background:#fff3cd;padding:6px}</style></head><body>
<h1>Newsdesk</h1><div id="app"></div>
<script>
const C = __CONFIG__;
let token = sessionStorage.getItem('t') || '';
const app = document.getElementById('app');
function el(tag, props, ...kids) { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter(Boolean)); return e; }
async function api(path, init = {}) {
  const r = await fetch(C.url + path, { ...init, headers: { apikey: C.key, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
  const text = await r.text();
  if (r.status === 401) { token = ''; sessionStorage.removeItem('t'); login(); throw new Error('Please sign in again'); }
  if (!r.ok) throw new Error(text);
  return text ? JSON.parse(text) : null;
}
const rpc = (fn, args) => api('/rest/v1/rpc/' + fn, { method: 'POST', body: JSON.stringify(args) });
const act = (label, fn) => el('button', { textContent: label, onclick: async () => { try { const out = await fn(); if (out !== false) { if (typeof out === 'string') alert(out); queue(); } } catch (e) { alert(e.message); } } });
function login() {
  const email = el('input', { type: 'email', placeholder: 'Email' }), pass = el('input', { type: 'password', placeholder: 'Password' });
  app.replaceChildren(email, pass, el('button', { textContent: 'Sign in', onclick: async () => {
    try { const s = await api('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email: email.value, password: pass.value }) });
      token = s.access_token; sessionStorage.setItem('t', token); queue(); } catch (e) { alert('Sign in failed'); } } }));
}
function nav() {
  return el('div', { className: 'row' }, el('button', { textContent: 'Review queue', onclick: queue }), el('button', { textContent: 'Published', onclick: live }),
    el('button', { textContent: 'New story', onclick: () => editor(null) }), el('button', { textContent: 'Listings', onclick: listings }),
    el('button', { textContent: 'Inbox', onclick: inbox }));
}
function editor(a) {
  const title = el('input', { value: a ? a.title : '', placeholder: 'Headline' });
  const summary = el('textarea', { value: a ? a.summary : '', rows: 2, placeholder: 'Summary (max 155 characters)' });
  const body = el('textarea', { value: a ? a.body_md : '', rows: 14, placeholder: 'Story' });
  const cat = el('select', {}, ...C.cats.map(c => el('option', { value: c, textContent: c })));
  if (a) cat.value = a.category;
  const sn = el('input', { placeholder: 'Source name' }), su = el('input', { placeholder: 'Source URL (https://...)' });
  const verb = el('input', { type: 'checkbox' });
  const extra = a ? [] : [sn, su, el('label', {}, verb, ' Wire copy, publish word for word (licence allows)')];
  app.replaceChildren(nav(), title, summary, body, cat, ...extra, act('Save to review queue', () => rpc('save_story', {
    p_id: a ? a.id : null, p_title: title.value, p_summary: summary.value, p_body: body.value, p_category: cat.value,
    p_source_name: sn.value, p_source_url: su.value, p_verbatim: verb.checked }).then(() => 'Saved')));
}
function state(a) {
  const last = (a.approvals || []).filter(x => x.content_hash === a.content_hash).sort((x, y) => y.id - x.id)[0];
  return !last ? 'Not reviewed' : last.decision === 'approve' ? 'Approved, publishing shortly' : 'Rejected';
}
async function queue() {
  if (!token) return login();
  const rows = await api('/rest/v1/articles?status=in.(in_review,draft)&select=*,article_sources(source_name,url),approvals(id,decision,content_hash)&order=updated_at.desc&limit=30');
  app.replaceChildren(nav(), el('p', { textContent: rows.length + ' waiting' }), ...rows.map(a => el('div', { className: 'card' },
    el('h3', { textContent: a.title }), el('p', { textContent: a.summary }),
    el('strong', { textContent: state(a) }),
    a.hero_url ? el('img', { src: a.hero_url, alt: a.hero_alt || '', style: 'max-width:100%' }) : null,
    el('p', { textContent: a.body_md, style: 'white-space:pre-wrap' }),
    a.review_notes ? el('p', { className: 'note', textContent: a.review_notes }) : null,
    ...a.article_sources.map(s => el('div', {}, el('a', { href: /^https?:/.test(s.url) ? s.url : '#', target: '_blank', rel: 'noopener', textContent: 'Source: ' + s.source_name }))),
    el('div', { className: 'row' },
      act('Approve', () => rpc('review_article', { p_id: a.id, p_hash: a.content_hash, p_decision: 'approve', p_note: '' }).then(r => r === 'recorded' ? 'Approved. It publishes within 2 minutes.' : r)),
      act('Reject', () => rpc('review_article', { p_id: a.id, p_hash: a.content_hash, p_decision: 'reject', p_note: '' })),
      el('button', { textContent: 'Edit', onclick: () => editor(a) })))),
    el('div', { className: 'row' }, act('STOP publishing', () => confirm('Stop all publishing?') ? rpc('set_publishing', { p_on: false }) : false), act('Resume publishing', () => rpc('set_publishing', { p_on: true }))));
}
async function live() {
  const rows = await api('/rest/v1/articles?status=eq.published&select=*&order=published_at.desc&limit=30');
  app.replaceChildren(nav(), ...rows.map(a => el('div', { className: 'card' }, el('h3', { textContent: a.title }),
    el('div', { className: 'row' }, el('button', { textContent: 'Correct', onclick: () => correction(a) }),
      act('Retract', async () => { const why = prompt('Reason shown to readers'); return why ? rpc('retract_story', { p_id: a.id, p_why: why }) : false; })))));
}
function correction(a) {
  const title = el('input', { value: a.title }), summary = el('textarea', { value: a.summary, rows: 2 }), body = el('textarea', { value: a.body_md, rows: 14 });
  const what = el('input', { placeholder: 'What was corrected (shown to readers)' });
  app.replaceChildren(nav(), title, summary, body, what, act('Publish correction', () => rpc('correct_story', { p_id: a.id, p_title: title.value, p_summary: summary.value, p_body: body.value, p_what: what.value })));
}
async function listings() {
  const rows = await api('/rest/v1/listings?status=in.(pending,live)&select=*&order=created_at.desc&limit=50');
  const set = (id, status) => api('/rest/v1/listings?id=eq.' + id, { method: 'PATCH', body: JSON.stringify({ status }) });
  app.replaceChildren(nav(), el('p', { textContent: rows.length + ' listings' }), ...rows.map(l => el('div', { className: 'card' },
    el('h3', { textContent: l.kind + ': ' + l.title + ' [' + l.status + ']' }), el('p', { textContent: l.body }), el('p', { textContent: l.contact_email }),
    el('div', { className: 'row' }, act('Make live', () => set(l.id, 'live')), act('Reject', () => set(l.id, 'rejected'))))));
}
async function inbox() {
  const [complaints, tips] = await Promise.all([
    api('/rest/v1/grievances?resolved_at=is.null&select=*&order=received_at'),
    api('/rest/v1/tips?select=*&order=created_at.desc&limit=30')]);
  const resolve = g => { const note = prompt('What was decided?'); if (!note) return false;
    return api('/rest/v1/grievances?id=eq.' + g.id, { method: 'PATCH', body: JSON.stringify({ resolution: note, resolved_at: new Date().toISOString() }) }).then(() => 'Saved. Email your reply to ' + g.email); };
  app.replaceChildren(nav(), el('h2', { textContent: 'Open grievances: ' + complaints.length }), ...complaints.map(g => el('div', { className: 'card' },
    el('p', { textContent: '#' + g.id + ' from ' + g.name + ' (' + g.email + ')' }), el('p', { textContent: g.complaint }), act('Resolve', () => resolve(g)))),
    el('h2', { textContent: 'Reader tips' }), ...tips.map(x => el('div', { className: 'card' }, el('p', { textContent: x.body }), el('p', { textContent: [x.name, x.contact].filter(Boolean).join(' · ') }))));
}
queue().catch(e => { app.textContent = e.message; });
</script></body></html>`;
