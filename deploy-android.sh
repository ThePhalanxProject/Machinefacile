#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")"
project=machinefacile-d94c9
site=machinefacile-d94c9-android
pkg=fr.machinefacile.android
keys="$HOME/.machinefacile-android"
mkdir -p "$keys"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [[ ${1:-} != --resume ]]; then
for cmd in firebase gcloud java javac unzip keytool openssl curl node; do command -v "$cmd" >/dev/null || { echo "Install $cmd"; exit 1; }; done
cache="/tmp/mf-android-$(id -u)"
mkdir -p "$cache"
[[ -O "$cache" ]] || exit 1
export GRADLE_USER_HOME="$cache/gradle"
export ANDROID_HOME="$cache/sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
if [[ ! -x "$cache/gradle-8.11.1/bin/gradle" ]]; then
  curl -fLsS --retry 3 https://downloads.gradle.org/distributions/gradle-8.11.1-bin.zip -o "$work/g.zip"
  echo "f397b287023acdba1e9f6fc5ea72d22dd63669d59ed4a289a29b1a76eee151c6  $work/g.zip" | sha256sum -c -
  unzip -qo "$work/g.zip" -d "$cache"
fi
sdkmanager="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
if [[ ! -x "$sdkmanager" ]]; then
  curl -fLsS --retry 3 https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip -o "$work/sdk.zip"
  unzip -q "$work/sdk.zip" -d "$work"
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  mv "$work/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
fi
"$sdkmanager" --sdk_root="$ANDROID_HOME" 'platforms;android-35' 'build-tools;35.0.0' 'platform-tools'
tools="$ANDROID_HOME/build-tools/35.0.0"
[[ -x "$tools/apksigner" && -f "$ANDROID_HOME/platforms/android-35/android.jar" ]] || exit 1

lookup_app(){
  firebase apps:list ANDROID --project "$project" --json | node -e '
  const apps=JSON.parse(require("fs").readFileSync(0)).result;
  console.log(apps.find(a=>(a.packageName||a.namespace)===process.argv[1])?.appId || "")' "$pkg"
}
id=$(lookup_app)
if [[ -z "$id" ]]; then
  firebase apps:create ANDROID Machinefacile --package-name "$pkg" --project "$project" --non-interactive
  id=$(lookup_app)
fi
[[ "$id" == 1:783528542331:android:* ]] || { echo "Android registration missing"; exit 1; }
firebase apps:sdkconfig ANDROID "$id" --project "$project" --out "$work/google-services.json" --non-interactive
node - "$work/google-services.json" "$pkg" "$id" <<'JS'
const [file,pkg,appId]=process.argv.slice(2);
const client=require(file).client.find(c=>c.client_info.android_client_info.package_name===pkg && c.client_info.mobilesdk_app_id===appId);
const apiKey=client?.api_key?.[0]?.current_key;
if(!apiKey)throw Error("Firebase Android configuration unavailable");
require("fs").writeFileSync("functions/android-client.json",JSON.stringify({appId,apiKey}));
JS
"$cache/gradle-8.11.1/bin/gradle" -p android --no-daemon assembleRelease
apk=$(find android/build/outputs/apk/release -name '*-unsigned.apk' -print -quit)
[[ -f "$apk" ]] || exit 1
if [[ ! -e "$keys/release.p12" && ! -e "$keys/password" ]]; then
  if curl -fsS "https://$site.web.app/sha256.txt" 2>/dev/null | grep -Eq '^[0-9a-f]{64}'; then
    echo "Restore the original signing directory before publishing an update."; exit 1
  fi
  openssl rand -hex 32 > "$keys/password"
  keytool -genkeypair -storetype PKCS12 -keystore "$keys/release.p12" -storepass:file "$keys/password" \
    -alias machinefacile -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Machinefacile Android"
fi
"$tools/zipalign" -f -p 4 "$apk" "$work/aligned.apk"
"$tools/apksigner" sign --ks "$keys/release.p12" --ks-pass "file:$keys/password" --v4-signing-enabled false --out downloads/Machinefacile.apk "$work/aligned.apk"
"$tools/apksigner" verify --verbose --print-certs downloads/Machinefacile.apk
sha256sum downloads/Machinefacile.apk | cut -d' ' -f1 > downloads/sha256.txt
echo "Back up $keys securely. Never publish its contents."
npm ci --prefix functions --ignore-scripts --no-audit --no-fund
gcloud services enable fcm.googleapis.com --project "$project"
sa="783528542331-compute@developer.gserviceaccount.com"
gcloud projects add-iam-policy-binding "$project" --member="serviceAccount:$sa" --role=roles/firebasecloudmessaging.admin --condition=None --quiet >/dev/null
firebase deploy --project "$project" --only functions:androidPush,functions:androidNotify
fi
[[ -s downloads/Machinefacile.apk && -s downloads/sha256.txt ]]
echo "$(cat downloads/sha256.txt)  downloads/Machinefacile.apk" | sha256sum -c -
for fn in androidPush androidNotify; do
  state=$(gcloud functions describe "$fn" --gen2 --region=europe-west1 --project "$project" --format='value(state)')
  [[ "$state" == ACTIVE ]] || { echo "$fn is $state. Stopping before publication."; exit 1; }
done
gcloud run services update androidpush --project "$project" --region europe-west1 --no-invoker-iam-check
# A valid unsigned callable request must reach the app and fail its account check.
status=$(curl -sS -o "$work/check.json" -w '%{http_code}' -H 'Content-Type: application/json' \
  -d '{"data":{"action":"config"}}' "https://europe-west1-$project.cloudfunctions.net/androidPush")
if [[ "$status" != 403 && "$status" != 401 ]] || ! grep -Eq 'PERMISSION_DENIED|UNAUTHENTICATED' "$work/check.json"; then
  echo "Unexpected Android authentication response ($status). Stopping before publication."
  exit 1
fi
if ! firebase hosting:sites:list --project "$project" --json | grep -F "$site" >/dev/null; then
  firebase hosting:sites:create "$site" --project "$project"
fi
firebase deploy --config android-hosting.json --project "$project" --only hosting
curl -fsSL --retry 3 "https://$site.web.app/Machinefacile.apk" -o "$work/download.apk"
cmp "$work/download.apk" downloads/Machinefacile.apk
echo "Verified download: https://$site.web.app/"
