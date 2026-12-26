#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")"
project=machinefacile-d94c9
sa="mf-alerts@$project.iam.gserviceaccount.com"
# Hosting from a fresh checkout would hide live billing.
node -e 'if(require("./public/billing-mode.json").mode!=="live" || require("./functions/stripe-enabled.json").mode!=="live") process.exit(1)' || {
  echo "Use your original live Stripe checkout. No changes made."; exit 1;
}
npm ci --prefix functions --ignore-scripts --no-audit --no-fund
if [[ ${1:-} != --resume ]]; then
  read -rp "Verified Brevo sender email: " sender
  read -rsp "Brevo API key (hidden): " key
  echo
  printf '%s' "$key" | node email-setup.js "$sender" "$project"
  unset key
fi
if ! gcloud iam service-accounts describe "$sa" --project "$project" >/dev/null 2>&1; then
  gcloud iam service-accounts create mf-alerts --project "$project" --display-name "Machinefacile email alerts"
fi
for role in datastore.viewer firebaseauth.viewer eventarc.eventReceiver; do
  gcloud projects add-iam-policy-binding "$project" --member="serviceAccount:$sa" --role="roles/$role" --condition=None --quiet >/dev/null
done
gcloud secrets add-iam-policy-binding MF_MAIL --member="serviceAccount:$sa" --role=roles/secretmanager.secretAccessor --project "$project" --quiet >/dev/null
if [[ ! -f functions/email-enabled.json ]]; then
  printf '{"serviceAccount":"%s"}\n' "$sa" > functions/email-enabled.json
fi
# IAM changes may take a few minutes to reach Eventarc. Retry only this error.
log=$(mktemp)
trap 'rm -f "$log"' EXIT
targets=functions:laundry,functions:remind,functions:emailAlerts
for delay in 0 30 60 120; do
  if (( delay )); then
    echo "Waiting ${delay}s for Eventarc permissions to propagate…"
    sleep "$delay"
  fi
  if firebase deploy --project "$project" --only "$targets" 2>&1 | tee "$log"; then
    break
  fi
  if (( delay == 120 )) || ! grep -Fq 'eventarc.events.receiveEvent' "$log"; then
    exit 1
  fi
done
# Only this trigger identity needs permission to invoke the private email service.
gcloud run services add-iam-policy-binding emailalerts --project "$project" --region europe-west1 \
  --member="serviceAccount:$sa" --role=roles/run.invoker --quiet >/dev/null
gcloud run services update laundry --project "$project" --region europe-west1 --no-invoker-iam-check
firebase deploy --project "$project" --only hosting
echo "Email alerts deployed. Check a short cycle with a verified account."
