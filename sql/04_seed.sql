-- Edit before running: your own email, and your sources.
insert into staff(email, role) values ('YOUR_EMAIL@example.com', 'admin') on conflict do nothing;

-- Add only feeds whose terms allow your use. Confirm each URL opens in a browser first.
-- rights: official | own | licensed  -> may be used to write stories
--         discovery_only            -> never used as story text
-- insert into sources(name, feed_url, kind, rights, tier) values
--   ('PIB', 'PASTE_THE_PIB_ENGLISH_RSS_URL', 'rss', 'official', 1),
--   ('State government releases', 'PASTE_URL', 'rss', 'official', 1);
