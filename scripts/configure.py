"""Reads config.env and writes ready-to-import files into ./ready
Usage: python3 scripts/configure.py"""
import json, pathlib, shutil, sys

root = pathlib.Path(__file__).resolve().parent.parent
env = {}
for line in (root / 'config.env').read_text().splitlines():
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1)
        env[k.strip()] = v.strip().strip('"')

CREDS = [  # id suffix, name, type, data
    ('supabase', 'NA Supabase', 'httpHeaderAuth', lambda: {'name': 'apikey', 'value': env['SUPABASE_SECRET_KEY']}),
    ('gemini', 'NA Gemini', 'httpHeaderAuth', lambda: bearer('GEMINI_API_KEY')),
    ('groq', 'NA Groq', 'httpHeaderAuth', lambda: bearer('GROQ_API_KEY')),
    ('openrouter', 'NA OpenRouter', 'httpHeaderAuth', lambda: bearer('OPENROUTER_API_KEY')),
    ('cloudflare', 'NA Cloudflare', 'httpHeaderAuth', lambda: bearer('CLOUDFLARE_API_TOKEN')),
    ('brevo', 'NA Brevo', 'httpHeaderAuth', lambda: {'name': 'api-key', 'value': env['BREVO_API_KEY']}),
    ('telegram', 'NA Telegram', 'telegramApi', lambda: {'accessToken': env['TELEGRAM_BOT_TOKEN'], 'baseUrl': env.get('TELEGRAM_URL', 'https://api.telegram.org')}),
    ('crypto', 'NA Publish Secret', 'crypto', lambda: {'hmacSecret': env['PUBLISH_SECRET']}),
]
def bearer(k): return {'name': 'Authorization', 'value': 'Bearer ' + env[k]}

cfg_path = root / 'n8n/00_config.json'
wf = json.loads(cfg_path.read_text())
node = next(n for n in wf['nodes'] if n['name'] == 'Settings')
head, body = node['parameters']['jsCode'].split('return [{ json: ', 1)
keys = json.loads(body.rsplit(' }];', 1)[0])
env.setdefault('CF_BASE', 'https://api.cloudflare.com/client/v4/accounts/' + env.get('CLOUDFLARE_ACCOUNT_ID', ''))
required = [k for k in keys if k != 'CHANNEL_CHAT_ID'] + ['SUPABASE_SECRET_KEY', 'PUBLISH_SECRET', 'TELEGRAM_BOT_TOKEN']
missing = [k for k in required if k != 'CF_BASE' and not env.get(k)]
missing += [k for k, v in env.items() if 'REPLACE' in v and k != 'CF_BASE']
missing = sorted(set(missing))
if missing:
    sys.exit('Fill these in config.env first: ' + ', '.join(missing))
if len(env['PUBLISH_SECRET']) < 32:
    sys.exit('PUBLISH_SECRET must be at least 32 characters. Try: openssl rand -hex 32')
for k in ('SITE_URL', 'SUPABASE_URL'):
    env[k] = env[k].rstrip('/')
node['parameters']['jsCode'] = head + 'return [{ json: ' + json.dumps({k: env.get(k, '') for k in keys}, indent=2) + ' }];'

out = root / 'ready'
shutil.rmtree(out, ignore_errors=True)
(out / 'workflows').mkdir(parents=True)
for f in (root / 'n8n').glob('*.json'):
    shutil.copy(f, out / 'workflows' / f.name)
(out / 'workflows/00_config.json').write_text(json.dumps(wf, indent=2))
creds = []
for suffix, name, type_, data in CREDS:
    try:
        d = data()
    except KeyError as e:
        sys.exit(f'Fill {e.args[0]} in config.env')
    creds.append({'id': ('nacred' + suffix).ljust(16, '0')[:16], 'name': name, 'type': type_, 'data': d})
(out / 'credentials.json').write_text(json.dumps(creds, indent=2))
(out / 'credentials.json').chmod(0o600)
print('Wrote ready/workflows and ready/credentials.json (contains secrets: delete it after import).')
