#!/usr/bin/env bash
# Run in the Cloud Shell checkout. Secrets stay out of arguments and files.
set -euo pipefail
set +x
cd "$(dirname "$0")"
mode=${1:-test}
project=machinefacile-d94c9
if [[ "$mode" != test && "$mode" != live ]]; then echo "Use test or live"; exit 1; fi
if [[ "$mode" == live ]]; then
  read -rp "Your French auto-entrepreneur live Stripe account ID (acct_...): " MF_ACCOUNT
  [[ "$MF_ACCOUNT" =~ ^acct_[a-zA-Z0-9]+$ ]] || exit 1
  export MF_ACCOUNT
  read -rp "Confirm this seller qualifies for franchise en base de TVA and is ready for real payments without VAT. Type LIVE: " confirm
  [[ "$confirm" == LIVE ]] || exit 1
fi
if [[ "$mode" == test && -e functions/stripe-enabled.json ]] && grep -q '"live"' functions/stripe-enabled.json; then
  echo "Refusing to replace live billing with a sandbox."; exit 1
fi
npm ci --prefix functions --ignore-scripts --no-audit --no-fund
gcloud services enable secretmanager.googleapis.com --project="$project"
read -rsp "Paste Stripe ${mode} secret key (hidden), then press Enter: " key
echo
printf '%s' "$key" | node stripe-setup.js "$mode" "$project"
unset key
echo "Setup saved. Deploy from this checkout with the commands in README.md."
