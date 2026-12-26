#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
project=machinefacile-d94c9
site=$project-android
base=https://$project.web.app
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
node -e 'if(require("./android-hosting.json").hosting.site!==process.argv[1])process.exit(1)' "$site"
curl -fsS "$base/manifest.json" -o "$work/manifest.json"
node -e 'if(require(process.argv[1]).display!=="standalone")process.exit(1)' "$work/manifest.json"
curl -fsS "$base/sw.js" -o "$work/sw.js"
grep -q showNotification "$work/sw.js"
if ! curl -fsS "$base/vapid.txt" | tr -d '\r\n' | grep -Eq '^B[A-Za-z0-9_-]{86}=?$'; then
  echo "Web Push public key missing or invalid. Check Firebase Cloud Messaging before testing iPhone alerts."
else
  echo "Public Web Push key present. Device test still required."
fi
if [[ ! -s downloads/Machinefacile.apk || ! -s downloads/sha256.txt ]]; then
  echo "Signed Android files missing. Run from your original Android deployment checkout."
  exit 1
fi
echo "$(cat downloads/sha256.txt)  downloads/Machinefacile.apk" | sha256sum -c -
curl -fsS "https://$site.web.app/Machinefacile.apk" -o "$work/current.apk" || { echo "Finish Android deployment first with bash deploy-android.sh --resume"; exit 1; }
cmp "$work/current.apk" downloads/Machinefacile.apk || { echo "Different Android release online. Stopping."; exit 1; }
firebase deploy --config android-hosting.json --project "$project" --only hosting
curl -fsS "https://$site.web.app/" -o "$work/index.html"
cmp "$work/index.html" downloads/index.html
echo "Verified installation page https://$site.web.app/#iphone"
