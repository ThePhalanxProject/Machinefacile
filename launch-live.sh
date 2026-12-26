#!/usr/bin/env bash
set -euo pipefail
set +x
cd "$(dirname "$0")"
project=machinefacile-d94c9
for tool in firebase gcloud node npm curl; do command -v "$tool" >/dev/null; done
if [[ ${1:-} == --resume ]]; then
  npm ci --prefix functions --ignore-scripts --no-audit --no-fund
else
  bash stripe-setup.sh live
fi
node <<'JS'
const cfg = require("./functions/stripe-enabled.json");
if (cfg.project !== "machinefacile-d94c9" || cfg.mode !== "live" ||
    !cfg.month || !cfg.year || !cfg.portal || require("./public/billing-mode.json").mode !== "live")
  throw Error("Missing live configuration.");
require("./functions/tax").taxOptions(cfg);
console.log("Deploying for", cfg.account);
JS
firebase deploy --project "$project" --only functions:billing,functions:stripeWebhook
for service in stripewebhook billing; do
  gcloud run services update "$service" --project "$project" --region europe-west1 --no-invoker-iam-check
done
# An unsigned webhook must reach our signature check and be rejected.
base="https://europe-west1-$project.cloudfunctions.net"
status=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$base/stripeWebhook")
[[ "$status" == 400 ]] || { echo "Webhook returned $status. Hosting unchanged."; exit 1; }
curl -fsS -X OPTIONS -H "Origin: https://$project.web.app" -H "Access-Control-Request-Method: POST" "$base/billing" >/dev/null
firebase deploy --project "$project" --only hosting
curl -fsS "https://$project.web.app/billing-mode.json" | node -e 'if(JSON.parse(require("fs").readFileSync(0)).mode !== "live") process.exit(1)'
echo "Live mode published. Verify the first resident payment and invoice in Stripe."
