-- Functions used by the n8n workflows, the website and the admin page. Run after 01 and 02.
alter table articles add column if not exists hero_alt text;
alter table articles add column if not exists review_notes text;
alter table story_clusters add column if not exists draft_attempts int not null default 0;
alter table subscribers add column if not exists confirm_sent_at timestamptz;
alter table grievances add column if not exists ack_sent_at timestamptz;

create table settings (key text primary key, value text not null);
insert into settings values ('publishing_enabled', 'true');
create table newsletter_log (
  day date not null, subscriber_id uuid not null references subscribers(id) on delete cascade,
  primary key (day, subscriber_id));
create table tips (
  id bigint generated always as identity primary key,
  name text, contact text, body text not null, created_at timestamptz not null default now());
alter table settings enable row level security;
alter table newsletter_log enable row level security;
alter table tips enable row level security;
create policy staff_read_tips on tips for select to authenticated using (my_role() in ('reporter','editor','admin'));
create policy staff_read_settings on settings for select to authenticated using (my_role() is not null);
create policy public_read_corrections on corrections for select using (
  exists (select 1 from articles a where a.id = article_id and a.status in ('published','retracted')));

create or replace function make_slug(p_title text) returns text language sql volatile as $$
  select coalesce(nullif(trim(both '-' from left(regexp_replace(lower(p_title), '[^a-z0-9]+', '-', 'g'), 70)), ''), 'story')
         || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)
$$;

-- Ingest ---------------------------------------------------------------
create or replace function ingest_items(p_source_id bigint, p_items jsonb) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  insert into raw_items(source_id, url, url_hash, title, body, published_at)
  select p_source_id, i->>'url', encode(digest(i->>'url', 'sha256'), 'hex'),
         left(i->>'title', 300), left(i->>'body', 6000),
         case when i->>'published_at' ~ '^\d{4}-\d{2}-\d{2}' then (i->>'published_at')::timestamptz end
  from jsonb_array_elements(p_items) i
  where coalesce(i->>'url','') ~ '^https?://' and coalesce(i->>'title','') <> ''
  on conflict (url_hash) do nothing;
  get diagnostics n = row_count;
  if jsonb_array_length(p_items) > 0 then
    update sources set last_ok_at = now() where id = p_source_id;
  end if;
  return n;
end $$;

-- Cluster --------------------------------------------------------------
create or replace function assign_cluster(p_item_id bigint, p_embedding text, p_min float, p_tier text)
returns bigint language plpgsql security definer set search_path = public, extensions as $$
declare c bigint; t text;
begin
  select title into t from raw_items where id = p_item_id and state = 'new';
  if not found then return null; end if;
  c := match_cluster(p_embedding::vector(1024), p_min);
  if c is null then
    insert into story_clusters(headline, embedding, risk_tier)
    values (t, p_embedding::vector(1024), p_tier) returning id into c;
  elsif p_tier = 'C' then
    update story_clusters set risk_tier = 'C' where id = c;
  end if;
  update raw_items set cluster_id = c, state = 'clustered' where id = p_item_id;
  return c;
end $$;

-- Draft ----------------------------------------------------------------
-- Stories that have at least one source we are allowed to use. Counting the attempt
-- here stops one bad story from using the daily model allowance again and again.
create or replace function draft_queue(p_limit int) returns table(cluster_id bigint, risk_tier text, sources jsonb)
language plpgsql security definer set search_path = public, extensions as $$
begin
  return query
  with picked as (
    select c.id from story_clusters c
    where c.draft_attempts < 2 and c.created_at > now() - interval '24 hours'
      and not exists (select 1 from articles a where a.cluster_id = c.id)
      and exists (select 1 from raw_items r join sources s on s.id = r.source_id
                  where r.cluster_id = c.id and s.rights in ('official','own','licensed')
                    and s.kind <> 'wire' and length(coalesce(r.body,'')) > 200)
    order by (select count(*) from raw_items r where r.cluster_id = c.id) desc, c.created_at desc
    limit p_limit for update skip locked
  ), bumped as (
    update story_clusters c set draft_attempts = c.draft_attempts + 1
    where c.id in (select p.id from picked p) returning c.id, c.risk_tier
  )
  select b.id, b.risk_tier::text,
    (select jsonb_agg(jsonb_build_object('name', s.name, 'url', r.url, 'raw_item_id', r.id,
                                         'text', r.title || '. ' || r.body))
     from (select * from raw_items x where x.cluster_id = b.id order by x.id limit 5) r
     join sources s on s.id = r.source_id
     where s.rights in ('official','own','licensed') and s.kind <> 'wire')
  from bumped b;
end $$;

create or replace function save_draft(p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid; v_slug text;
begin
  if coalesce(jsonb_array_length(p->'sources'), 0) = 0 then raise exception 'draft has no sources'; end if;
  if coalesce(p->>'origin','') not in ('ai_assisted','template') then raise exception 'bad origin'; end if;
  v_slug := coalesce(p->>'slug', make_slug(p->>'title'));
  insert into articles(cluster_id, slug, title, summary, body_md, category, state_code, city, origin, status, review_notes)
  values ((p->>'cluster_id')::bigint, v_slug, p->>'title', p->>'summary', p->>'body_md',
          coalesce(nullif(p->>'category',''), 'india'), nullif(p->>'state_code',''), nullif(p->>'city',''),
          p->>'origin', 'in_review', p->>'review_notes')
  on conflict (slug) do nothing
  returning id into v_id;
  if v_id is null then return null; end if;
  insert into article_sources(article_id, raw_item_id, source_name, url)
  select v_id, (s->>'raw_item_id')::bigint, s->>'name', s->>'url'
  from jsonb_array_elements(p->'sources') s
  on conflict do nothing;
  update raw_items set state = 'used' where cluster_id = (p->>'cluster_id')::bigint;
  return v_id;
end $$;

create or replace function set_hero(p_id uuid, p_url text, p_alt text, p_ai boolean) returns void
language sql security definer set search_path = public as $$
  update articles a set hero_url = p_url, hero_alt = p_alt, hero_is_ai = p_ai
  where a.id = p_id and a.status = 'in_review'
    and not exists (select 1 from approvals x where x.article_id = a.id)
$$;

-- Publish --------------------------------------------------------------
create or replace function publish_queue() returns table(article_id uuid)
language sql security definer set search_path = public as $$
  select a.id from articles a
  where a.status = 'in_review'
    and (select value from settings where key = 'publishing_enabled') = 'true'
    and (a.origin in ('template','wire_verbatim') or coalesce((
          select decision from approvals p
          where p.article_id = a.id and p.content_hash = a.content_hash
          order by p.id desc limit 1), 'none') = 'approve')
  order by a.updated_at limit 20
$$;

-- Published stories not yet sent to a channel. The insert is the lock against double posting.
create or replace function claim_posts(p_channel text) returns table(id uuid, title text, summary text, slug text)
language sql security definer set search_path = public as $$
  with c as (
    insert into distribution_log(article_id, channel, status)
    select a.id, p_channel, 'claimed' from articles a
    where a.status = 'published' and a.published_at > now() - interval '6 hours'
    order by a.published_at limit 5
    on conflict do nothing returning article_id
  )
  select a.id, a.title, a.summary, a.slug from c join articles a on a.id = c.article_id
$$;

-- Mail -----------------------------------------------------------------
create or replace function newsletter_batch(p_limit int) returns table(id uuid, email text, state_code text)
language sql security definer set search_path = public as $$
  select s.id, s.email, s.state_code from subscribers s
  where s.confirmed_at is not null and s.unsubscribed_at is null
    and not exists (select 1 from newsletter_log l where l.subscriber_id = s.id
                    and l.day = (now() at time zone 'Asia/Kolkata')::date)
  limit p_limit
$$;
create or replace function newsletter_sent(p_id uuid) returns void
language sql security definer set search_path = public as $$
  insert into newsletter_log values ((now() at time zone 'Asia/Kolkata')::date, p_id) on conflict do nothing
$$;
create or replace function desk_queue(p_limit int) returns table(kind text, ref text, email text)
language sql security definer set search_path = public as $$
  (select 'confirm', s.id::text, s.email from subscribers s
    where s.confirmed_at is null and s.unsubscribed_at is null and s.confirm_sent_at is null limit p_limit)
  union all
  (select 'grievance', g.id::text, g.email from grievances g where g.ack_sent_at is null limit p_limit)
$$;
create or replace function desk_sent(p_kind text, p_ref text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_kind = 'confirm' then
    update subscribers set confirm_sent_at = now() where id = p_ref::uuid;
  else
    update grievances set ack_sent_at = now(), acknowledged_at = coalesce(acknowledged_at, now())
    where id = p_ref::bigint;
  end if;
end $$;

-- Operations -----------------------------------------------------------
create or replace function log_error(p_workflow text, p_node text, p_message text, p_url text) returns void
language sql security definer set search_path = public as $$
  insert into workflow_errors(workflow, node, message, execution_url)
  values (p_workflow, p_node, left(p_message, 500), p_url)
$$;

create or replace function health_report() returns text
language plpgsql security definer set search_path = public as $$
declare out text := ''; n int;
begin
  select count(*) into n from sources where active and kind = 'rss'
    and (last_ok_at is null or last_ok_at < now() - interval '3 hours');
  if n > 0 then out := out || n || ' source(s) silent for 3 hours. '; end if;
  select count(*) into n from articles where status = 'in_review' and updated_at < now() - interval '4 hours';
  if n > 0 then out := out || n || ' story(ies) waiting for review over 4 hours. '; end if;
  select count(*) into n from grievances where resolved_at is null and received_at < now() - interval '10 days';
  if n > 0 then out := out || n || ' grievance(s) older than 10 days. '; end if;
  select count(*) into n from workflow_errors where created_at > now() - interval '30 minutes';
  if n > 0 then out := out || n || ' workflow error(s) in 30 minutes. '; end if;
  update listings set status = 'expired' where status = 'live' and expires_at < now();
  update raw_items set body = null where fetched_at < now() - interval '14 days' and body is not null;
  return coalesce(nullif(out, ''), 'ok');
end $$;

-- Admin page (signed-in staff) ------------------------------------------
create or replace function save_story(p_id uuid, p_title text, p_summary text, p_body text,
  p_category text, p_source_name text, p_source_url text, p_verbatim boolean)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid;
begin
  if coalesce(my_role(), '') not in ('reporter','editor','admin') then raise exception 'forbidden'; end if;
  if length(trim(p_title)) = 0 or length(trim(p_body)) = 0 then raise exception 'title and body are required'; end if;
  if p_id is null then
    if coalesce(p_source_url,'') !~ '^https?://' then raise exception 'a source URL is required'; end if;
    insert into articles(slug, title, summary, body_md, category, origin, status)
    values (make_slug(p_title), p_title, p_summary, p_body, p_category,
            case when p_verbatim then 'wire_verbatim' else 'human' end,
            case when p_verbatim then 'draft' else 'in_review' end)
    returning id into v_id;
    insert into article_sources(article_id, source_name, url) values (v_id, p_source_name, p_source_url);
    -- A verbatim wire item skips text approval, so only an editor can release it.
    if p_verbatim and my_role() in ('editor','admin') then
      update articles set status = 'in_review' where id = v_id;
    end if;
  else
    update articles set title = p_title, summary = p_summary, body_md = p_body,
      category = p_category, updated_at = now()
    where id = p_id and status in ('draft','in_review') and origin <> 'wire_verbatim' returning id into v_id;
    if v_id is null then raise exception 'story cannot be edited'; end if;
    update articles set origin = 'human' where id = v_id and origin = 'template';
    update articles set status = 'in_review' where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function correct_story(p_id uuid, p_title text, p_summary text, p_body text, p_what text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if coalesce(my_role(), '') not in ('editor','admin') then return 'forbidden'; end if;
  if length(trim(p_what)) = 0 then return 'note_required'; end if;
  perform apply_correction(p_id, p_title, p_summary, p_body, auth.jwt() ->> 'email', p_what);
  return 'corrected';
end $$;

create or replace function retract_story(p_id uuid, p_why text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(my_role(), '') not in ('editor','admin') then return 'forbidden'; end if;
  update articles set status = 'retracted', updated_at = now() where id = p_id and status = 'published';
  if not found then return 'not_published'; end if;
  insert into corrections(article_id, what_changed, editor) values (p_id, 'Retracted: ' || p_why, auth.jwt() ->> 'email');
  return 'retracted';
end $$;

create or replace function set_publishing(p_on boolean) returns text
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(my_role(), '') not in ('editor','admin') then return 'forbidden'; end if;
  update settings set value = p_on::text where key = 'publishing_enabled';
  return 'publishing_enabled=' || p_on::text;
end $$;

-- Who may call what. Server functions: n8n and the Worker only.
do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('ingest_items','assign_cluster','draft_queue','save_draft','set_hero','publish_queue',
      'claim_posts','newsletter_batch','newsletter_sent','desk_queue','desk_sent','log_error','health_report','make_slug')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('save_story','correct_story','retract_story','set_publishing')
  loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- Table access for the server key (Supabase grants this by default; stated here to be explicit).
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Public image bucket (Supabase only).
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets(id, name, public) values ('media', 'media', true) on conflict do nothing;
  end if;
end $$;

-- Ads staff approve or reject listings from the admin page.
create policy staff_update_listings on listings for update to authenticated
  using (my_role() in ('ads','admin')) with check (my_role() in ('ads','admin'));
create policy staff_read_approvals on approvals for select to authenticated
  using (my_role() in ('reporter','editor','admin'));

-- A simple view is writable and skips row rules, so visitors get read access only.
revoke all on public_listings from anon, authenticated;
grant select on public_listings to anon, authenticated;

create policy staff_update_grievances on grievances for update to authenticated
  using (my_role() in ('editor','admin')) with check (my_role() in ('editor','admin'));

-- Explicit API grants: newer Supabase projects do not expose new tables automatically.
grant usage on schema public to anon, authenticated, service_role;
grant select on articles, article_sources, corrections to anon, authenticated;
grant select on listings, grievances, workflow_errors, llm_usage, tips, settings, approvals to authenticated;
grant update (status, paid) on listings to authenticated;
grant update (resolved_at, resolution) on grievances to authenticated;
grant execute on function my_role() to anon, authenticated;
