#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
project=machinefacile-d94c9
region=europe-west1
sa="mf-alerts@$project.iam.gserviceaccount.com"
member="serviceAccount:$sa"
node -e 'if(require("./functions/email-enabled.json").serviceAccount!==process.argv[1]) process.exit(1)' "$sa" || {
  echo "Use your original email-enabled checkout."; exit 1;
}
npm ci --prefix functions --ignore-scripts --no-audit --no-fund
gcloud services enable cloudtasks.googleapis.com --project "$project"
if ! gcloud tasks queues describe cyclemail --location "$region" --project "$project" >/dev/null 2>&1; then
  gcloud tasks queues create cyclemail --location "$region" --project "$project" \
    --max-attempts=8 --min-backoff=5s --max-backoff=60s
fi
gcloud tasks queues add-iam-policy-binding cyclemail --project "$project" --location "$region" \
  --member="$member" --role=roles/cloudtasks.enqueuer --quiet >/dev/null
gcloud iam service-accounts add-iam-policy-binding "$sa" --project "$project" \
  --member="$member" --role=roles/iam.serviceAccountUser --condition=None --quiet >/dev/null
firebase deploy --project "$project" --only functions:cyclemail
gcloud run services add-iam-policy-binding cyclemail --project "$project" --region "$region" \
  --member="$member" --role=roles/run.invoker --quiet >/dev/null
uri=$(gcloud run services describe cyclemail --region "$region" --project "$project" --format='value(status.url)')
[[ "$uri" == https://*.run.app ]] || { echo "Missing private worker URL"; exit 1; }
node -e 'const fs=require("node:fs"),file="./functions/email-enabled.json";fs.writeFileSync(file, JSON.stringify({...require(file),uri:process.argv[1]}))' "$uri"
firebase deploy --project "$project" --only functions:emailAlerts,functions:remind
echo "Cycle email deadlines enabled for new cycles."
