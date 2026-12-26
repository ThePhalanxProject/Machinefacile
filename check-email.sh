#!/usr/bin/env bash
# Read-only. No payloads containing addresses, keys or raw provider errors.
set -euo pipefail
project=machinefacile-d94c9
gcloud functions describe emailAlerts --gen2 --region=europe-west1 --project="$project" \
  --format='table(state,eventTrigger.triggerRegion,eventTrigger.serviceAccountEmail)'
gcloud logging read 'resource.type="cloud_run_revision" AND (resource.labels.service_name="emailalerts" OR resource.labels.service_name="cyclemail") AND (jsonPayload.component="machine-mail" OR httpRequest.status>=400 OR textPayload:"Email alert failed" OR severity>=ERROR)' \
  --project="$project" --freshness=30m --limit=15 \
  --format='table(timestamp,httpRequest.status,severity,jsonPayload.kind,jsonPayload.outcome,jsonPayload.count,jsonPayload.code,jsonPayload.reason)'
gcloud logging read 'resource.type="cloud_run_revision" AND (resource.labels.service_name="remind" OR (resource.labels.service_name="emailalerts" OR resource.labels.service_name="cyclemail")) AND httpRequest.status:*' \
  --project="$project" --freshness=10m --limit=12 \
  --format='table(timestamp,resource.labels.service_name,httpRequest.status)'
