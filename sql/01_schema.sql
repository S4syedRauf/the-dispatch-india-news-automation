create extension if not exists pgcrypto;
create extension if not exists vector;

create table sources (
  id bigint generated always as identity primary key,
  name text not null,
  feed_url text not null unique,
  kind text not null check (kind in ('rss','api','form','wire')),
  rights text not null check (rights in ('licensed','official','own','discovery_only')),
  tier int not null check (tier between 1 and 3),
  poll_minutes int not null default 15,
  terms_url text,
  active boolean not null default true,
  last_ok_at timestamptz
);

create table story_clusters (
  id bigint generated always as identity primary key,
  headline text not null,
  embedding vector(1024),
  risk_tier char(1) not null default 'C' check (risk_tier in ('A','B','C')),
  created_at timestamptz not null default now()
);

create table raw_items (
  id bigint generated always as identity primary key,
  source_id bigint not null references sources(id),
  url text not null,
  url_hash text not null unique,
  title text not null,
  body text,
  published_at timestamptz,
  cluster_id bigint references story_clusters(id),
  state text not null default 'new' check (state in ('new','clustered','used','rejected')),
  fetched_at timestamptz not null default now()
);

create table articles (
  id uuid primary key default gen_random_uuid(),
  cluster_id bigint references story_clusters(id),
  slug text not null unique,
  title text not null,
  summary text not null,
  body_md text not null,
  category text not null,
  state_code text,
  city text,
  language text not null default 'en-IN',
  origin text not null check (origin in ('template','ai_assisted','human','wire_verbatim')),
  status text not null default 'draft' check (status in ('draft','in_review','published','retracted')),
  content_hash text generated always as
    (encode(digest(title || E'\n' || summary || E'\n' || body_md, 'sha256'), 'hex')) stored,
  hero_url text,
  hero_is_ai boolean not null default false,
  published_at timestamptz,
  updated_at timestamptz not null default now()
);
create index on articles (status, published_at desc);
create index on articles (category, state_code, published_at desc);

create table article_sources (
  article_id uuid references articles(id) on delete cascade,
  raw_item_id bigint references raw_items(id) on delete set null,
  source_name text not null,
  url text not null,
  primary key (article_id, url)
);

create table approvals (
  id bigint generated always as identity primary key,
  article_id uuid not null references articles(id) on delete cascade,
  content_hash text not null,
  editor text not null,
  decision text not null check (decision in ('approve','reject')),
  note text,
  created_at timestamptz not null default now()
);

create table corrections (
  id bigint generated always as identity primary key,
  article_id uuid not null references articles(id),
  what_changed text not null,
  editor text not null,
  created_at timestamptz not null default now()
);

create table distribution_log (
  article_id uuid references articles(id) on delete cascade,
  channel text not null,
  external_id text,
  status text not null,
  created_at timestamptz not null default now(),
  primary key (article_id, channel)
);

create table subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  state_code text,
  consent_text_version text not null,
  consented_at timestamptz not null default now(),
  confirmed_at timestamptz,
  unsubscribed_at timestamptz
);

create table listings (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('job','classified','ad')),
  title text not null,
  body text not null,
  city text,
  contact_email text not null,
  paid boolean not null default false,
  status text not null default 'pending' check (status in ('pending','live','rejected','expired')),
  expires_at timestamptz not null default now() + interval '30 days',
  created_at timestamptz not null default now()
);

create table grievances (
  id bigint generated always as identity primary key,
  article_id uuid references articles(id),
  name text not null,
  email text not null,
  complaint text not null,
  received_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  resolution text
);

create table llm_usage (
  day date not null default (now() at time zone 'utc')::date,
  provider text not null,
  requests int not null default 0,
  tokens bigint not null default 0,
  primary key (day, provider)
);

create table model_config (
  task text not null,
  priority int not null,
  provider text not null,
  model text not null,
  daily_request_cap int not null,
  enabled boolean not null default true,
  primary key (task, priority)
);

create table workflow_errors (
  id bigint generated always as identity primary key,
  workflow text not null,
  node text,
  message text not null,
  execution_url text,
  created_at timestamptz not null default now()
);

-- The only door to "published". AI output cannot pass without a human approval of the exact text.
create or replace function publish_article(p_id uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare a articles;
begin
  select * into a from articles where id = p_id for update;
  if not found then return 'not_found'; end if;
  if a.status = 'published' then return 'already_published'; end if;
  if a.status = 'retracted' then return 'retracted'; end if;
  if not exists (select 1 from article_sources s where s.article_id = a.id) then
    return 'no_source';
  end if;
  if a.origin in ('ai_assisted','human') and coalesce((
       select decision from approvals p
       where p.article_id = a.id and p.content_hash = a.content_hash
       order by p.id desc limit 1), 'none') <> 'approve' then
    return 'not_approved';
  end if;
  update articles set status = 'published', published_at = now(), updated_at = now()
  where id = a.id;
  return 'published';
end $$;

revoke execute on function publish_article(uuid) from public, anon, authenticated;
grant execute on function publish_article(uuid) to service_role;

do $$
declare t text;
begin
  foreach t in array array['sources','story_clusters','raw_items','articles','article_sources',
    'approvals','corrections','distribution_log','subscribers','listings','grievances',
    'llm_usage','model_config','workflow_errors'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

create policy public_read_articles on articles for select using (status = 'published');
create policy public_read_sources on article_sources for select using (
  exists (select 1 from articles a where a.id = article_id and a.status = 'published'));
create view public_listings as
  select id, kind, title, body, city, expires_at from listings
  where status = 'live' and expires_at > now();
grant select on public_listings to anon;

-- Second lock: even a direct UPDATE with the secret key cannot publish unapproved text.
create or replace function enforce_publish_rules() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare a articles;
begin
  select * into a from articles where id = new.id;
  if a.status <> 'published' then return null; end if;
  if not exists (select 1 from article_sources s where s.article_id = a.id) then
    raise exception 'publish blocked: no source';
  end if;
  if a.origin in ('ai_assisted','human') and coalesce((
       select decision from approvals p
       where p.article_id = a.id and p.content_hash = a.content_hash
       order by p.id desc limit 1), 'none') <> 'approve' then
    raise exception 'publish blocked: not approved';
  end if;
  return null;
end $$;

create constraint trigger articles_publish_rules
  after insert or update on articles
  deferrable initially deferred
  for each row execute function enforce_publish_rules();

-- Correct a live story: approval, new text and public correction note in one transaction.
create or replace function apply_correction(p_id uuid, p_title text, p_summary text,
  p_body text, p_editor text, p_what text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  insert into approvals(article_id, content_hash, editor, decision, note)
  values (p_id, encode(digest(p_title || E'\n' || p_summary || E'\n' || p_body, 'sha256'), 'hex'),
          p_editor, 'approve', p_what);
  update articles set title = p_title, summary = p_summary, body_md = p_body, updated_at = now()
  where id = p_id;
  insert into corrections(article_id, what_changed, editor) values (p_id, p_what, p_editor);
end $$;

revoke execute on function apply_correction(uuid,text,text,text,text,text) from public, anon, authenticated;
grant execute on function apply_correction(uuid,text,text,text,text,text) to service_role;
