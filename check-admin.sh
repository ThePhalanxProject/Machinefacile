#!/usr/bin/env bash
# No message bodies, email addresses, queue payloads or credentials.
set -eu
project=machinefacile-d94c9
region=europe-west1
cd "$(dirname "$0")"
node -e 'const fs=require("fs"),f="./functions/email-enabled.json";console.log("Checkout:",!fs.existsSync(f)?"missing email settings":require(f).uri?"deadlines enabled":"no worker URL")'
for fn in cyclemail emailAlerts remind; do
  echo "$fn"
  gcloud functions describe "$fn" --project "$project" --region "$region" --gen2 --format='value(state,updateTime)' || echo "Unavailable"
done
gcloud tasks queues describe cyclemail --location "$region" --project "$project" --format='value(state)' || echo "Queue unavailable"
gcloud logging read 'resource.type="cloud_run_revision" AND (resource.labels.service_name="cyclemail" OR resource.labels.service_name="emailalerts" OR resource.labels.service_name="remind") AND (jsonPayload.kind="overdue" OR jsonPayload.outcome="enqueue_failed" OR httpRequest.status>=400 OR severity>=ERROR)' \
  --project="$project" --freshness=24h --limit=40 \
  --format='table(timestamp,resource.labels.service_name,httpRequest.status,jsonPayload.machine,jsonPayload.outcome,jsonPayload.count,jsonPayload.code,jsonPayload.reason,jsonPayload.due)'
