# News automation: go-live guide

India news platform: n8n workflows, database, website and staff page.

```
RSS feeds -> n8n -> Supabase -> AI draft + checks -> editor approves at /admin
          -> n8n sends signed webhook -> website publishes -> Telegram, email
Weather bulletin: template, publishes without approval.
```

## What is in the box

| Folder / file | What it is |
|---|---|
| `n8n/` | 15 importable workflows |
| `sql/` | database, run in order 01 to 04 |
| `site/` | Cloudflare Worker: website, forms, publish webhook, `/admin` |
| `config.env.example` | the one file you fill |
| `scripts/configure.py` | turns `config.env` into ready-to-import files |
| `scripts/publish_all.sh` | publishes workflows in the right order |
| `scripts/backup.sh`, `epaper.py`, `crawl_check.py` | backup, PDF edition, search check |
| `docker-compose.yml` | runs n8n |

## Tested and not tested

**Tested** in n8n 2.50.21 against a real Postgres database, with local stand-ins for Supabase's API and for every outside service: import, publishing, ingest, clustering, drafting, provider fallback, blocking an invented number, total AI outage, chart and image steps, approval in a real browser, signed publishing, Telegram, email confirmation and edition, grievance reply, listings, correction, retraction, stop switch, error alert, health check.

**Not tested:** real Supabase (including image upload to its storage), Cloudflare deployment, real AI, Telegram, Brevo and MET Norway accounts, Docker Compose, `backup.sh`. Expect small fixes on first contact. Step 8 finds them.

## You need

- A computer with a terminal, and a server or always-on PC with Docker (2 GB RAM or more).
- Free accounts: Supabase, Cloudflare, Google AI Studio, Groq, OpenRouter, Brevo, Telegram.
- A domain (paid) for real launch. A free `workers.dev` address is enough for trials.
- An editor. AI stories never publish without one.

## Step 1. Database (Supabase)

1. Create a project in an India region.
2. In `sql/04_seed.sql`, put your email and your feeds. Add only feeds whose terms allow reuse. Feeds marked `discovery_only` are never used as story text.
3. In the SQL editor run `01_schema.sql`, `02_app.sql`, `03_automation.sql`, `04_seed.sql`, in that order, once each.
4. Authentication: **turn off "Allow new users to sign up"**. This is important, because staff access is matched by email address.
5. Authentication > Users > Add user: your email and a strong password, marked as confirmed.
6. Copy the project URL, the publishable key and the secret key.

The first account has role `admin`. To add an editor: add the user in Authentication, then run
`insert into staff values('editor@example.com','editor');`

## Step 2. Keys

| Key | Where |
|---|---|
| Gemini | Google AI Studio > API keys |
| Groq | console.groq.com > API keys |
| OpenRouter | openrouter.ai > Keys |
| Cloudflare | Account ID, and an API token with Workers AI permission |
| Brevo | SMTP and API > API keys. Verify your sender and domain (SPF, DKIM, DMARC) |
| Telegram | @BotFather > /newbot. Send your bot a message, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `chat.id` |

For a public channel, add the bot as channel administrator.

Never use keys found on GitHub or shared by others. Do not send private or personal data to free AI tiers.

## Step 3. Website (Cloudflare)

1. Edit `site/wrangler.toml`: name, `SITE_URL`, Supabase URL and publishable key.
2. Edit the trust page texts in `site/worker.js` (`const STATIC`). Add your real owner, editor and grievance officer.
3. Run:

```sh
cd site
npx wrangler login
openssl rand -hex 32            # keep this: it is PUBLISH_SECRET
npx wrangler secret put SUPABASE_SECRET_KEY
npx wrangler secret put PUBLISH_SECRET
npx wrangler deploy
```

4. Open the site and `/admin`. Sign in.
5. In Cloudflare: add your domain, add a rate limit rule for POST requests, and check that bot settings do not block search crawlers.

## Step 4. Configure

```sh
cp config.env.example config.env     # fill every REPLACE
python3 scripts/configure.py
```

`SITE_URL` must match the deployed site. `PUBLISH_SECRET` must match the Worker secret. Confirm each model name in the provider's console, because names change.

## Step 5. Start n8n

On the server, in this folder:

```sh
echo "N8N_ENCRYPTION_KEY=$(openssl rand -hex 32)" > .env    # once only; back it up
docker compose up -d
```

From your computer: `ssh -L 5678:localhost:5678 user@your-server`, then open `http://localhost:5678` and **create the owner account**.

## Step 6. Import

Use these commands, not the editor's "Import from file". The command line keeps the workflow IDs, so workflows can find each other.

```sh
docker compose cp ready n8n:/tmp/ready
docker compose exec -u root n8n chown -R node /tmp/ready
docker compose exec n8n n8n import:credentials --input=/tmp/ready/credentials.json
docker compose exec n8n n8n import:workflow --separate --input=/tmp/ready/workflows
```

## Step 7. Publish (turn on)

```sh
N8N="docker compose exec -T n8n n8n" sh scripts/publish_all.sh
docker compose restart n8n
docker compose exec -u root n8n rm -rf /tmp/ready
rm -r ready                      # it holds your keys
```

All workflows are now live on their schedules (IST). To try one at once, open it and press **Execute workflow**.

## Step 8. Check before inviting readers

| # | Do | Expect |
|---|---|---|
| 1 | Run `NA 06 Weather`, wait 2 minutes | bulletin on the site and in your channel |
| 2 | Run `NA 01`, then `NA 02`, then `NA 03` | Telegram alert, story in `/admin` |
| 3 | Approve it | live within 2 minutes |
| 4 | Open the story | sources shown; chart or image loads if there is one |
| 5 | Subscribe with your own email | confirmation arrives within 10 minutes |
| 6 | Send a grievance | reply email, and it shows in Inbox |
| 7 | Press STOP publishing, approve a story | it stays unpublished until you resume |
| 8 | `python3 scripts/crawl_check.py <story URL>` | `PASS` |

If a run fails, open n8n > Executions, click the red run, read the failed node.

| Symptom | Usual cause |
|---|---|
| 401 from Supabase | wrong secret key |
| Publish alert, status 401 | `PUBLISH_SECRET` differs between Worker and `config.env`, or server clock is wrong |
| No drafts | feed text under 200 characters, source is `discovery_only`, or AI keys and model names are wrong |
| Image missing | Supabase storage bucket `media` absent, or upload refused |
| No Telegram message | wrong chat ID, or bot not started |

## n8n Cloud, or import from the editor

Not tested. The steps above assume your own server. Importing from the editor gives each workflow a new ID, so you must link them by hand:

1. Import all 15 files. Create the 8 credentials with the exact names in `scripts/configure.py`, and select them in each node that shows a warning.
2. Edit `NA 00 Config` with the values from your `config.env`.
3. In **every** workflow that has a `Config` node, select `NA 00 Config` in that node.
4. Link these too:

| Workflow | Node and target |
|---|---|
| NA 01 Ingest (every 15 min) | `Each source` → NA 01b Ingest one source |
| NA 02 Cluster (every 15 min) | `Each item` → NA 02b Cluster one item |
| NA 03 Draft (every 30 min) | `Each story` → NA 03b Draft one story |
| NA 03b Draft one story | `Write` → NA 04 AI router with fallback; `Check` → NA 04 AI router with fallback; `Add visual` → NA 05 Visuals (SVG chart or AI illustration) |
| NA 05 Visuals (SVG chart or AI illustration) | `Plan` → NA 04 AI router with fallback |

5. In each workflow's settings, set Error Workflow to `NA 11 Error handler`.
6. Publish in the order given in `n8n/publish_order.txt` (00, 11, 04, 05, 01b, 02b, 03b first, then the rest).

Cloud plans are paid and count executions. `NA 07` alone runs 720 times a day, so change its schedule to every 10 or 15 minutes.

## Daily use

- **`/admin`:** Review queue, Edit, Approve, Reject, New story, Published (Correct, Retract), Listings (admin or ads role), Inbox, STOP and Resume.
- Read the source link before approving. The checks catch new numbers and long copied text, not a wrong name.
- A story that fails the checks twice is dropped. It does not reach the queue.
- Wire copy that must stay word for word (such as PB-SHABD): New story, tick the wire box, and follow the provider's credit and watermark terms.
- **PDF edition:** `pip install playwright && playwright install chromium`, then `python3 scripts/epaper.py https://yourdomain.in/epaper/2026-12-30 edition.pdf`.
- **Backup:** schedule `scripts/backup.sh`, and test a restore monthly.

## Change settings later

Open `NA 00 Config` in n8n, edit the value, press **Publish**. Change keys under Credentials.

## Not included

Facebook, Instagram, X and WhatsApp posting; online payments; reporter photo upload; translation; live blogs; native mobile apps; printing and delivery; automatic fraud screening of listings. Sources must be RSS or Atom.

## Before public launch

Get a media lawyer to check: publisher details to the Ministry of Information and Broadcasting, grievance officer, data protection duties, source licences, and PRGI registration if you print. This system does not make you compliant by itself, and it cannot promise search ranking.
