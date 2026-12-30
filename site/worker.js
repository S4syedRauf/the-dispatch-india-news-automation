// News site, forms, signed publish webhook and staff page in one Cloudflare Worker.
import { ADMIN_HTML } from './admin.js';

const enc = new TextEncoder();
const CATEGORIES = ['india', 'local', 'business', 'sports', 'weather', 'world', 'technology'];

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ist = d => d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST' : '';
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '#';

async function db(env, path, init = {}) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers: { apikey: env.SUPABASE_SECRET_KEY, 'content-type': 'application/json', ...init.headers }
  });
  if (!res.ok) throw new Error(`database ${res.status}`);
  const t = await res.text();
  return t ? JSON.parse(t) : null;
}
const insert = (env, table, row) => db(env, table, { method: 'POST', headers: { prefer: 'return=minimal' }, body: JSON.stringify(row) });

// Text only: headings, bullet lists and paragraphs. Raw HTML is never passed through.
function markdown(md) {
  return String(md || '').split(/\n{2,}/).map(block => {
    const b = block.trim();
    if (!b) return '';
    if (/^#{1,3}\s/.test(b)) return `<h2>${esc(b.replace(/^#+\s*/, ''))}</h2>`;
    if (/^[-*]\s/.test(b)) return `<ul>${b.split('\n').map(l => `<li>${esc(l.replace(/^[-*]\s*/, ''))}</li>`).join('')}</ul>`;
    return `<p>${esc(b)}</p>`;
  }).join('\n');
}

function page(env, { title, desc = '', path = '/', body, head = '', status = 200 }) {
  const name = env.SITE_NAME || 'News';
  const html = `<!doctype html><html lang="en-IN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}${title === name ? '' : ' | ' + esc(name)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(env.SITE_URL + path)}">
<link rel="alternate" type="application/rss+xml" href="/rss.xml">
<style>
body{font:17px/1.6 Georgia,serif;margin:0;color:#111;background:#fff}
header,main,footer{max-width:760px;margin:auto;padding:12px 16px}
header{border-bottom:3px solid #111}nav a,footer a{margin-right:12px;display:inline-block}
a{color:#0b4ea2}h1{line-height:1.25}img{max-width:100%;height:auto}
.meta{font:13px sans-serif;color:#555}li.story{margin:0 0 18px}ul.list{list-style:none;padding:0}
input,select,textarea,button{font:16px sans-serif;padding:10px;width:100%;box-sizing:border-box;margin:4px 0}
input[type=checkbox]{width:auto}.hp{position:absolute;left:-9999px}
@media print{header nav,footer,.noprint{display:none}}
</style>${head}</head><body>
<header><a href="/" style="font:bold 28px Georgia;text-decoration:none;color:#111">${esc(name)}</a>
<nav>${CATEGORIES.map(c => `<a href="/section/${c}">${c[0].toUpperCase() + c.slice(1)}</a>`).join('')}
<a href="/search">Search</a><a href="/epaper">E-paper</a><a href="/jobs">Jobs</a><a href="/classifieds">Classifieds</a><a href="/newsletter">Subscribe</a></nav></header>
<main>${body}</main>
<footer class="meta">${Object.keys(STATIC).map(k => `<a href="/${k}">${STATIC[k][0]}</a>`).join('')}<a href="/grievance">Grievance</a><a href="/post">Post a listing</a><a href="/tip">Send a tip</a></footer>
</body></html>`;
  return new Response(html, { status, headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': status === 200 ? 'public, max-age=60' : 'no-store',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin'
  } });
}

// Edit these texts before launch.
const STATIC = {
  about: ['About', 'Who owns and edits this publication, with a postal address and contact email.'],
  'editorial-policy': ['Editorial policy', 'We publish with named sources. Reports other than fixed data bulletins are approved by an editor before publication.'],
  corrections: ['Corrections', 'We correct errors openly. A note is added to the corrected story. Write to us through the grievance form.'],
  'ai-use': ['AI use', 'Software helps us collect source material, draft and check reports. Editors approve reports before publication. AI illustrations are labelled.'],
  privacy: ['Privacy', 'We store the details you give in our forms only to provide that service. Write to us to see, correct or delete them.'],
  terms: ['Terms', 'Add your terms of use here.'],
  contact: ['Contact', 'Add your editorial and grievance officer contact details here.']
};

const FIELDS = 'slug,title,summary,category,state_code,published_at';
const storyList = rows => rows.length
  ? `<ul class="list">${rows.map(a => `<li class="story"><a href="/news/${esc(a.slug)}"><strong>${esc(a.title)}</strong></a><br>${esc(a.summary)}<div class="meta">${esc(a.category)} · ${ist(a.published_at)}</div></li>`).join('')}</ul>`
  : '<p>No stories yet.</p>';
const published = (env, query = '') => db(env, `articles?status=eq.published&select=${FIELDS}&order=published_at.desc&limit=30${query}`);

async function article(env, slug) {
  const rows = await db(env, `articles?slug=eq.${encodeURIComponent(slug)}&status=in.(published,retracted)&select=*,article_sources(source_name,url),corrections(what_changed,created_at)`);
  const a = rows[0];
  if (!a) return page(env, { title: 'Not found', body: '<h1>Story not found</h1>', status: 404 });
  const path = `/news/${a.slug}`;
  if (a.status === 'retracted') {
    return page(env, { title: 'Retracted', path, status: 410, body: `<h1>This story has been retracted</h1>${a.corrections.map(c => `<p>${esc(c.what_changed)}</p>`).join('')}` });
  }
  const ld = {
    '@context': 'https://schema.org', '@type': 'NewsArticle', headline: a.title, description: a.summary,
    datePublished: a.published_at, dateModified: a.updated_at, mainEntityOfPage: env.SITE_URL + path,
    image: a.hero_url ? [a.hero_url] : undefined, articleSection: a.category,
    author: { '@type': 'Organization', name: `${env.SITE_NAME} News Desk`, url: env.SITE_URL + '/about' },
    publisher: { '@type': 'Organization', name: env.SITE_NAME, url: env.SITE_URL },
    citation: a.article_sources.map(s => s.url)
  };
  const head = `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<meta property="og:type" content="article"><meta property="og:title" content="${esc(a.title)}">
<meta property="og:description" content="${esc(a.summary)}">${a.hero_url ? `<meta property="og:image" content="${esc(a.hero_url)}">` : ''}`;
  const share = encodeURIComponent(`${a.title} ${env.SITE_URL}${path}`);
  const body = `<article><h1>${esc(a.title)}</h1><p><em>${esc(a.summary)}</em></p>
<div class="meta">${esc(env.SITE_NAME)} News Desk · Published ${ist(a.published_at)} · Updated ${ist(a.updated_at)}</div>
${a.hero_url ? `<figure><img src="${esc(safeUrl(a.hero_url))}" alt="${esc(a.hero_alt)}">${a.hero_is_ai ? '<figcaption class="meta">AI-generated illustration</figcaption>' : ''}</figure>` : ''}
${markdown(a.body_md)}
<h2>Sources</h2><ul>${a.article_sources.map(s => `<li><a href="${esc(safeUrl(s.url))}" rel="nofollow noopener">${esc(s.source_name)}</a></li>`).join('')}</ul>
${a.corrections.length ? `<h2>Corrections</h2><ul>${a.corrections.map(c => `<li>${ist(c.created_at)}: ${esc(c.what_changed)}</li>`).join('')}</ul>` : ''}
<p class="noprint"><a href="https://wa.me/?text=${share}">Share on WhatsApp</a> · <a href="/grievance?article=${a.id}">Report an error</a></p></article>`;
  return page(env, { title: a.title, desc: a.summary, path, head, body });
}

const trap = '<input class="hp" name="website" tabindex="-1" autocomplete="off">';
const FORMS = {
  newsletter: { title: 'Daily email edition', fields: `<input name="email" type="email" required placeholder="Email"><input name="state_code" maxlength="2" placeholder="State code, e.g. TS (optional)"><label><input type="checkbox" name="consent" required> I agree to receive the daily email and can unsubscribe at any time.</label>` },
  grievance: { title: 'Grievance or correction request', fields: `<input name="name" required maxlength="100" placeholder="Your name"><input name="email" type="email" required placeholder="Email"><textarea name="complaint" required maxlength="4000" rows="6" placeholder="What is wrong, and on which page"></textarea>` },
  post: { title: 'Post a job, classified or advertisement', fields: `<select name="kind"><option value="job">Job</option><option value="classified">Classified</option><option value="ad">Advertisement enquiry</option></select><input name="title" required maxlength="120" placeholder="Title"><textarea name="body" required maxlength="3000" rows="6" placeholder="Details. Do not ask applicants for money."></textarea><input name="city" maxlength="60" placeholder="City"><input name="contact_email" type="email" required placeholder="Contact email">` },
  tip: { title: 'Send a news tip', fields: `<input name="name" maxlength="100" placeholder="Name (optional)"><input name="contact" maxlength="150" placeholder="How to reach you (optional)"><textarea name="body" required maxlength="4000" rows="6" placeholder="What happened, where and when"></textarea>` }
};

async function submit(env, kind, req, url) {
  if (Number(req.headers.get('content-length') || 0) > 20000) return new Response('Too large', { status: 413 });
  if (req.headers.get('origin') && req.headers.get('origin') !== url.origin) return new Response('Forbidden', { status: 403 });
  const f = Object.fromEntries(await req.formData());
  const done = msg => page(env, { title: 'Received', path: `/${kind}`, body: `<h1>Received</h1><p>${msg}</p>` });
  if (f.website) return done('Thank you.');
  const t = (k, n) => String(f[k] || '').trim().slice(0, n);
  const mail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  const bad = () => page(env, { title: 'Check the form', body: '<h1>Please check the form and try again</h1>', status: 400 });
  if (kind === 'newsletter') {
    const email = t('email', 150).toLowerCase();
    if (!mail(email) || !f.consent) return bad();
    await db(env, 'subscribers?on_conflict=email', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({ email, state_code: t('state_code', 2).toUpperCase() || null, consent_text_version: 'v1' }) });
    return done('Check your email for a confirmation link. It can take a few minutes.');
  }
  if (kind === 'grievance') {
    const email = t('email', 150);
    if (!mail(email) || !t('name', 100) || !t('complaint', 4000)) return bad();
    const id = url.searchParams.get('article');
    await insert(env, 'grievances', { name: t('name', 100), email, complaint: t('complaint', 4000), article_id: /^[0-9a-f-]{36}$/.test(id || '') ? id : null });
    return done('We will acknowledge your complaint by email.');
  }
  if (kind === 'post') {
    const email = t('contact_email', 150);
    if (!mail(email) || !t('title', 120) || !t('body', 3000) || !['job', 'classified', 'ad'].includes(f.kind)) return bad();
    await insert(env, 'listings', { kind: f.kind, title: t('title', 120), body: t('body', 3000), city: t('city', 60) || null, contact_email: email });
    return done('Your listing will appear after review.');
  }
  if (!t('body', 4000)) return bad();
  await insert(env, 'tips', { name: t('name', 100), contact: t('contact', 150), body: t('body', 4000) });
  return done('Thank you. An editor will read it.');
}

async function publish(env, req) {
  const ts = req.headers.get('x-timestamp') || '';
  const sig = req.headers.get('x-signature') || '';
  const raw = await req.text();
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return new Response('Stale request', { status: 401 });
  if (!safeEqual(sig, await hmacHex(env.PUBLISH_SECRET, `${ts}.${raw}`))) return new Response('Bad signature', { status: 401 });
  let body;
  try { body = JSON.parse(raw); } catch { return new Response('Bad JSON', { status: 400 }); }
  if (!/^[0-9a-f-]{36}$/.test(body?.article_id || '')) return new Response('Bad article_id', { status: 400 });
  const result = await db(env, 'rpc/publish_article', { method: 'POST', body: JSON.stringify({ p_id: body.article_id }) });
  const ok = result === 'published' || result === 'already_published';
  return Response.json({ result }, { status: ok ? 200 : 409 });
}

const xml = (body, type = 'application/xml') => new Response('<?xml version="1.0" encoding="UTF-8"?>' + body, { headers: { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'public, max-age=300' } });

async function route(req, env) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/(.)\/$/, '$1');
  const key = p.slice(1);
  if (req.method === 'POST') {
    if (p === '/api/publish') return publish(env, req);
    if (Object.hasOwn(FORMS, key)) return submit(env, key, req, url);
    if (p === '/confirm' || p === '/unsubscribe') {
      const id = url.searchParams.get('id') || '', sig = url.searchParams.get('sig') || '';
      if (!/^[0-9a-f-]{36}$/.test(id) || !safeEqual(sig, await hmacHex(env.PUBLISH_SECRET, `sub.${id}`))) return new Response('Bad link', { status: 403 });
      const now = new Date().toISOString();
      await db(env, `subscribers?id=eq.${id}`, { method: 'PATCH', headers: { prefer: 'return=minimal' },
        body: JSON.stringify(p === '/confirm' ? { confirmed_at: now, unsubscribed_at: null } : { unsubscribed_at: now }) });
      return page(env, { title: 'Done', path: p, body: `<h1>${p === '/confirm' ? 'Subscription confirmed' : 'You are unsubscribed'}</h1>` });
    }
    return new Response('Not found', { status: 404 });
  }
  if (p === '/') return page(env, { title: env.SITE_NAME, desc: `Latest news from ${env.SITE_NAME}`, body: `<h1>Latest</h1>${storyList(await published(env))}` });
  if (p.startsWith('/news/')) return article(env, decodeURIComponent(p.slice(6)));
  let m;
  if ((m = p.match(/^\/section\/([a-z]+)$/))) return page(env, { title: m[1], path: p, body: `<h1>${esc(m[1])}</h1>${storyList(await published(env, `&category=eq.${m[1]}`))}` });
  if ((m = p.match(/^\/local\/([A-Za-z]{2})$/))) return page(env, { title: `Local ${m[1].toUpperCase()}`, path: p, body: `<h1>${esc(m[1].toUpperCase())}</h1>${storyList(await published(env, `&state_code=eq.${m[1].toUpperCase()}`))}` });
  if (p === '/search') {
    const q = (url.searchParams.get('q') || '').replace(/[^\p{L}\p{N} ]/gu, '').trim().slice(0, 60);
    const rows = q ? await published(env, `&title=ilike.*${encodeURIComponent(q)}*`) : [];
    return page(env, { title: 'Search', path: p, head: '<meta name="robots" content="noindex">', body: `<h1>Search</h1><form><input name="q" value="${esc(q)}" placeholder="Words in the headline"><button>Search</button></form>${q ? storyList(rows) : ''}` });
  }
  if (p === '/epaper' || (m = p.match(/^\/epaper\/(\d{4}-\d{2}-\d{2})$/))) {
    const day = m?.[1] || new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    const from = new Date(`${day}T00:00:00+05:30`);
    if (isNaN(from)) return new Response('Bad date', { status: 400 });
    const to = new Date(from.getTime() + 86400000);
    const rows = await db(env, `articles?status=eq.published&published_at=gte.${from.toISOString()}&published_at=lt.${to.toISOString()}&select=slug,title,summary,body_md,category&order=category,published_at&limit=60`);
    return page(env, { title: `E-paper ${day}`, path: `/epaper/${day}`, head: '<style>.paper{column-width:220px;column-gap:20px;font-size:14px}.paper article{margin-bottom:18px}.paper h2{font-size:18px;line-height:1.2}</style>',
      body: `<h1>Edition of ${day}</h1><p class="noprint"><button onclick="print()">Download or print PDF</button></p><div class="paper">${rows.map(a => `<article><h2><a href="/news/${esc(a.slug)}">${esc(a.title)}</a></h2>${markdown(a.body_md)}</article>`).join('') || '<p>No stories on this date.</p>'}</div>` });
  }
  if (p === '/jobs' || p === '/classifieds') {
    const rows = await db(env, `public_listings?kind=eq.${p === '/jobs' ? 'job' : 'classified'}&order=expires_at.desc&limit=50`);
    return page(env, { title: p.slice(1), path: p, body: `<h1>${p === '/jobs' ? 'Jobs' : 'Classifieds'}</h1><p>Never pay to apply. <a href="/post">Post a listing</a></p>${rows.map(r => `<h2>${esc(r.title)}</h2><p>${esc(r.body)}</p><div class="meta">${esc(r.city)} · <a href="/grievance">Report</a></div>`).join('') || '<p>None yet.</p>'}` });
  }
  if (Object.hasOwn(FORMS, key)) {
    const f = FORMS[key];
    return page(env, { title: f.title, path: p, body: `<h1>${f.title}</h1><form method="post" action="${esc(p + url.search)}">${f.fields}${trap}<button>Send</button></form>` });
  }
  if (p === '/confirm' || p === '/unsubscribe') {
    return page(env, { title: 'Confirm', path: p, head: '<meta name="robots" content="noindex">', body: `<h1>${p === '/confirm' ? 'Confirm subscription' : 'Unsubscribe'}</h1><form method="post" action="${esc(p + url.search)}"><button>${p === '/confirm' ? 'Confirm' : 'Unsubscribe'}</button></form>` });
  }
  if (Object.hasOwn(STATIC, key)) return page(env, { title: STATIC[key][0], path: p, body: `<h1>${STATIC[key][0]}</h1><p>${STATIC[key][1]}</p>` });
  if (p === '/admin') {
    return new Response(ADMIN_HTML.replace('__CONFIG__', JSON.stringify({ url: env.SUPABASE_URL, key: env.SUPABASE_PUBLISHABLE_KEY, cats: CATEGORIES }).replace(/</g, '\\u003c')),
      { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } });
  }
  if (p === '/robots.txt') {
    const allow = ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'].map(b => `User-agent: ${b}\nAllow: /\n`).join('\n');
    return new Response(`${allow}\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nAllow: /\nDisallow: /admin\n\nSitemap: ${env.SITE_URL}/sitemap.xml\nSitemap: ${env.SITE_URL}/news-sitemap.xml\n`);
  }
  if (env.INDEXNOW_KEY && key === `${env.INDEXNOW_KEY}.txt`) return new Response(env.INDEXNOW_KEY);
  if (p === '/sitemap.xml') {
    const rows = await db(env, 'articles?status=eq.published&select=slug,updated_at&order=published_at.desc&limit=5000');
    return xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${esc(env.SITE_URL)}/</loc></url>${rows.map(a => `<url><loc>${esc(env.SITE_URL)}/news/${esc(a.slug)}</loc><lastmod>${esc(a.updated_at)}</lastmod></url>`).join('')}</urlset>`);
  }
  if (p === '/news-sitemap.xml') {
    const rows = await db(env, `articles?status=eq.published&published_at=gte.${new Date(Date.now() - 172800000).toISOString()}&select=slug,title,published_at&order=published_at.desc&limit=1000`);
    return xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${rows.map(a => `<url><loc>${esc(env.SITE_URL)}/news/${esc(a.slug)}</loc><news:news><news:publication><news:name>${esc(env.SITE_NAME)}</news:name><news:language>en</news:language></news:publication><news:publication_date>${esc(a.published_at)}</news:publication_date><news:title>${esc(a.title)}</news:title></news:news></url>`).join('')}</urlset>`);
  }
  if (p === '/rss.xml') {
    const rows = await published(env);
    return xml(`<rss version="2.0"><channel><title>${esc(env.SITE_NAME)}</title><link>${esc(env.SITE_URL)}</link><description>Latest news</description>${rows.map(a => `<item><title>${esc(a.title)}</title><link>${esc(env.SITE_URL)}/news/${esc(a.slug)}</link><guid>${esc(env.SITE_URL)}/news/${esc(a.slug)}</guid><pubDate>${new Date(a.published_at).toUTCString()}</pubDate><description>${esc(a.summary)}</description></item>`).join('')}</channel></rss>`, 'application/rss+xml');
  }
  return page(env, { title: 'Not found', body: '<h1>Page not found</h1>', status: 404 });
}

export default {
  async fetch(req, env) {
    try { return await route(req, env); }
    catch (e) { console.error(e.message); return new Response('Temporary error. Please try again.', { status: 502 }); }
  }
};
