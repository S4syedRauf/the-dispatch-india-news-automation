#!/bin/sh
# Publishes all workflows in the right order. Restart n8n afterwards.
# Usage: sh scripts/publish_all.sh            (n8n installed directly)
#        N8N="docker compose exec -T n8n n8n" sh scripts/publish_all.sh
cd "$(dirname "$0")/.." || exit 1
N8N="${N8N:-n8n}"
while read -r id; do
  $N8N publish:workflow --id="$id" </dev/null || { echo "FAILED to publish $id"; exit 1; }
done < n8n/publish_order.txt
echo "All published. Restart n8n now."
