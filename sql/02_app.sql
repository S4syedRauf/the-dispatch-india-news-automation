-- Staff roles for the dashboard (Supabase Auth). Run after schema.sql.
create table staff (
  email text primary key,
  role text not null check (role in ('reporter','editor','ads','admin'))
);
alter table staff enable row level security;

create or replace function my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from staff where email = (auth.jwt() ->> 'email')
$$;

create policy staff_read_articles on articles for select to authenticated
  using (my_role() in ('reporter','editor','admin'));
create policy staff_read_sources on article_sources for select to authenticated
  using (my_role() in ('reporter','editor','admin'));
create policy staff_read_listings on listings for select to authenticated
  using (my_role() in ('ads','admin'));
create policy staff_read_grievances on grievances for select to authenticated
  using (my_role() in ('editor','admin'));
create policy staff_read_errors on workflow_errors for select to authenticated
  using (my_role() = 'admin');
create policy staff_read_usage on llm_usage for select to authenticated
  using (my_role() = 'admin');

-- Editor decision from the dashboard. p_hash is the version shown on screen.
create or replace function review_article(p_id uuid, p_hash text, p_decision text, p_note text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if coalesce(my_role(), '') not in ('editor','admin') then return 'forbidden'; end if;
  if not exists (select 1 from articles where id = p_id and content_hash = p_hash) then
    return 'text_changed';
  end if;
  insert into approvals(article_id, content_hash, editor, decision, note)
  values (p_id, p_hash, auth.jwt() ->> 'email', p_decision, p_note);
  return 'recorded';
end $$;
revoke execute on function review_article(uuid,text,text,text) from public, anon;
grant execute on function review_article(uuid,text,text,text) to authenticated;

-- Counts one model call and says whether the daily cap still allows it.
create or replace function take_quota(p_provider text, p_cap int) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into llm_usage(provider, requests) values (p_provider, 1)
  on conflict (day, provider) do update set requests = llm_usage.requests + 1
  returning requests into n;
  return n <= p_cap;
end $$;
revoke execute on function take_quota(text,int) from public, anon, authenticated;
grant execute on function take_quota(text,int) to service_role;

-- Nearest story from the last 48 hours, or null if none is similar enough.
create or replace function match_cluster(p_embedding vector(1024), p_min float)
returns bigint language sql stable set search_path = public, extensions as $$
  select id from story_clusters
  where created_at > now() - interval '48 hours' and 1 - (embedding <=> p_embedding) >= p_min
  order by embedding <=> p_embedding limit 1
$$;
revoke execute on function match_cluster(vector, float) from public, anon, authenticated;
grant execute on function match_cluster(vector, float) to service_role;
