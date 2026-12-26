# Machines faciles

French mobile web app for one or more residences. Each residence starts with five washers and five dryers. Residents start the physical appliance themselves, enter the time, then confirm collection. The countdown never releases a machine automatically.

## Access and pricing

- Any verified account can join residence01 without a code. Everyone who joins can view display names and machine status. Only admins use single-use invitations. Keep these private.
- All registered residents of the building see current names and timers. Use a short display name. Other residents cannot see billing data or email addresses.
- One washer start and one dryer start are free per account, in either order. Each credit is consumed at start, even for an early release. Existing trial users keep their remaining credits. Paid subscribers get both types for €1 per month or €10 per 12 months. A paid subscription supersedes any unused trial.
- Only the current owner and a building admin can release a cycle, even after expiry. Admins can put idle machines into maintenance. Admin access is free. The admin controls appear on the machine cards.
- Firestore transactions check the account, availability and cycle ID. History records who released a cycle. Browser writes are denied. In-app alerts appear for ten seconds and beep after user interaction. Background notifications use the latest device registered per account and follow phone sound settings. Users can watch availability for three hours and request a five-minute reminder, then two-minute reminders. Delivery depends on device permissions and connectivity. The scheduled job checks every minute.

## Deploy a pilot

Use a dedicated Firebase project. These instructions assume the default Hosting site. No manual Firebase config in the HTML is needed. Hosting serves /__/firebase/init.json.

1. In Firebase Console, add a web app, enable Authentication with Email/Password, create the default Firestore database in production mode (Standard edition, Native mode, e.g. Paris europe-west9) and activate Blaze for Functions. Set budget alerts. Functions use europe-west1.
2. Install Node 22, Firebase CLI and Google Cloud CLI. From the repository root, replace YOUR_PROJECT_ID with the actual project ID.

```sh
export PROJECT=YOUR_PROJECT_ID
npm install -g firebase-tools
firebase login
npm ci --prefix functions
firebase deploy --project "$PROJECT" --only firestore:rules,hosting,functions:join,functions:laundry,functions:available,functions:remind
```

If the first Eventarc deployment reports service agent propagation, wait a few minutes and retry. The default deployment loads only the four laundry functions. Payment buttons cannot start Checkout until Stripe is configured.

3. Provision the building from a trusted local terminal. Use Application Default Credentials with access to this project. The terminal prints single-use codes. Keep them private. Repeating setup adds invitations without resetting the machines.

```sh
gcloud auth application-default login
gcloud auth application-default set-quota-project "$PROJECT"
node functions/setup.js "$PROJECT" residence01 admin
```

4. Open https://YOUR_PROJECT_ID.web.app and register. Verify the email. For admin access, expand “Je suis administrateur” and enter the invitation before submitting the profile. Residents enter only a display name. Use a separate resident login to test the free wash.
5. For web push, generate a Web Push certificate key pair in Firebase project settings under Cloud Messaging. Put just the public VAPID key on one line in public/vapid.txt locally. Redeploy Hosting. Enable reminders in the app on the phone. For iOS use the installed home screen app. The service worker handles push only. Live use requires a connection.

## Stripe Checkout

The setup script targets machinefacile-d94c9. Use the same signed-in Cloud Shell checkout throughout. Check your Stripe account and Firebase project before proceeding. The script reuses or creates VAT-inclusive recurring prices and a portal configuration, then creates a signed webhook endpoint in the selected Stripe environment. It passes the key and signing secret through standard input to Firebase Secret Manager. The local files functions/stripe-enabled.json and public/billing-mode.json contain configuration only. Keep both in your deployment checkout. A fresh clone lacks these files and a full deploy could remove billing functions or hide checkout.

### Sandbox

Use The Phalanx Project sandbox. Checkout requests Stripe Tax and saves the billing address. Configure the head office and any applicable registrations separately in Stripe Tax. Both prices include any applicable VAT. At the hidden prompt enter its secret key directly in Cloud Shell. Never paste the key into chat, terminal commands or GitHub. The setup command creates test resources but does not deploy or charge anyone.

```bash
git pull --ff-only origin main
bash stripe-setup.sh test
```

Deploy from this checkout after setup succeeds. The functions start private because this project's organization restricts allUsers bindings. To serve browsers and Stripe, allow public invocation for these two services only if authorized by your organization. The billing handler requires a verified Firebase account and validates the role, mode and plan. The webhook requires a valid Stripe signature.

```bash
firebase deploy --project machinefacile-d94c9 --only functions:billing,functions:stripeWebhook,hosting
gcloud run services update billing --project machinefacile-d94c9 --region europe-west1 --no-invoker-iam-check
gcloud run services update stripewebhook --project machinefacile-d94c9 --region europe-west1 --no-invoker-iam-check
```

Verify both functions deployed and check the endpoint in Stripe. The function URL uses stripeWebhook with a capital W. If your Cloud Run service name differs, use the deployed service name from gcloud run services list.

Open the app as an administrator and choose **Tester Stripe**. Use Stripe's test Visa 4242 4242 4242 4242 with a future expiry and any three-digit CVC. Check for confirmation in the app and a successful invoice.paid delivery in Stripe. Only administrators can test. Test customers, locks, payment dates and subscription IDs are independent of real subscriptions. Test both plans with separate test admin accounts or cancel a test subscription immediately in Stripe before testing another plan. Use **Gérer ou résilier** to verify payment method updates and cancellation at period end. Check a declined card and failed renewal too.

### Live

Use the French sole proprietor’s live Stripe account. Confirm the seller details, bank account, support contact, terms of sale, privacy notice and cancellation information before accepting payments. This launch assumes domestic sales under the French franchise en base de TVA. Live Checkout disables automatic tax and adds the exemption statement to new customer invoices. If the exemption ends, update the tax configuration before taking further payments, including renewals.

In the authenticated Cloud Shell checkout run:

```bash
git pull --ff-only origin main
bash launch-live.sh
```

A dedicated restricted account key (`rk_live_`) is supported. Grant read access for account details, subscriptions and invoices, and write access for Customers, Checkout Sessions, the billing portal, Products, Prices and Webhook Endpoints. The last three need write access for setup only. At runtime keep Prices readable. No payout or transfer permissions are required. If Stripe rejects a request, check its missing permission in the Dashboard. Never send a key in chat.

Enter the live account ID, confirm LIVE and enter the matching secret key only at the hidden prompt. The script checks the account, creates the plans and webhook, stores secrets, deploys both billing functions, checks public reachability and publishes Hosting last. If setup succeeded but deployment failed, run `bash launch-live.sh --resume` in the same checkout. Check the first real invoice, webhook delivery and access in the app. Residents can subscribe and administrators remain exempt. Disable the old test webhook in the Stripe sandbox after switching.

A verified webhook retrieves the latest Stripe subscription. Only a paid invoice and an active subscription with a matching customer, project and price grant access. A failed renewal does not extend access. Checkout expires after 35 minutes. During this window the same plan can be resumed. The script stops if the webhook already exists. For a failed deploy keep the existing setup files and rerun the deployment commands only. Back up the two configuration files before changing checkouts. Do not delete an existing live webhook to rerun setup.

## Automated checks

Run from the root with Java 21 and Firebase CLI installed. The tests use demo-mf and local Firestore. Without the emulator, npm test skips database tests.

```sh
firebase emulators:exec --only firestore --project demo-mf "npm --prefix functions test"
```

Test on two real phones before inviting residents. Start the same machine simultaneously, try a non-owner release, confirm the owner can release after expiry, test admin override and verify reminders with both screens locked. Check account recovery, reused admin invitations, and blocked access from a second residence. No automatic invitation expiry is configured.

## Email alerts for Machinefacile

Use the original live Cloud Shell checkout. In Brevo verify a sender, enable transactional email and create an API key that can list senders and send transactional emails. Use the API key, not the SMTP password.

```bash
cd ~/Machinefacile-Stripe
git pull --ff-only origin main
bash enable-email.sh
```

The script verifies the sender via Brevo, stores the sender and API key in Secret Manager as MF_MAIL and sets up a dedicated mf-alerts identity with Firestore and Firebase Authentication viewer access plus access to that secret. It deploys the email trigger, laundry, remind and Hosting. It preserves live Stripe settings. Keep the generated functions/email-enabled.json in this checkout. After a successful secret save, resume an interrupted deploy with `bash enable-email.sh --resume`.

Email is enabled by default. Change it in **Alertes par e-mail**. Owners receive cycle and snooze notifications. Residents with a three-hour availability watch receive releases in the same residence except their own. Recipients are resolved individually through Firebase Authentication. Only the verified address, machine label, event message and opaque retry identifier go to Brevo. Update the privacy notice to cover Brevo before enabling delivery. Email runs independently of browser notifications. Delivery retries stop after five minutes or a machine update.

Test with a short admin cycle. Confirm the completion message in the admin inbox and Brevo transactional logs. Activate a watch on a second verified account and release the machine. Only the watcher should receive the availability message. Repeat after disabling email. Check Firebase logs with `firebase functions:log --only emailAlerts --project machinefacile-d94c9`.

### Timed owner emails and administrator intervention

After Brevo setup, run `bash enable-deadlines.sh` from the same checkout. This enables Cloud Tasks, creates the cyclemail queue and private HTTP worker in europe-west1, and updates emailAlerts. The mf-alerts account enqueues tasks, acts as itself for OIDC and invokes the private worker. Keep the generated functions/email-enabled.json including the worker URL. No Hosting or Stripe changes are required.

New starts and extensions schedule two checks against the server-recorded cycle end. The first sends the owner a completion email even if the machine was released at or after the deadline. Early release cancels it. The minute scheduler provides a fallback with the same Brevo deduplication key. Availability emails are triggered separately by release and go only to other active watchers. A requested snooze retains its own reminder and leaves the escalation deadline unchanged.

At end plus ten minutes, the worker verifies that the same cycle is still assigned and asks each verified administrator of that residence to intervene. This operational email includes the machine ID and registered display name. It is independent of personal email settings. The machine stays assigned until someone authorized releases it. Dispatch and inbox times may differ. Jobs more than five minutes late are discarded.

For a live check, start a new short cycle, leave it assigned for ten minutes after completion, then release it with another resident watching. Run `bash check-email.sh` to see the ready, overdue and free outcomes. A duplicate outcome on the fallback is expected if the first send succeeded.

### Debugging administrator emails

Run `bash check-admin.sh` from the email-enabled checkout for the past 24 hours. Look for an overdue task scheduled at the extended cycle end plus ten minutes. A personal reminder does not change that deadline. The minute scheduler also checks each residence for machines between ten and fifteen minutes overdue and marks each qualifying cycle once. This adds Firestore reads for the building list and one time-range query per building each minute. Both paths use the same Brevo deduplication key per cycle and administrator.

A cancelled or superseded check found a changed assignment. No_admin means no admin profile in that residence. Inactive_or_unverified refers to the Firebase Authentication account. Accepted indicates Brevo accepted a request. Check Brevo transactional logs for actual delivery, blocking or bounces. The fallback can arrive up to one scheduler interval after the deadline plus delivery time. It does not backfill old or released assignments.

## Android APK outside Google Play

In an authenticated Google Cloud Shell with Firebase CLI, Java 17 or 21 and Node 22, run `bash deploy-android.sh` from the repository root. Review the Android SDK licence prompts. This registers fr.machinefacile.android, generates functions/android-client.json with public Firebase SDK settings, builds and signs the app, grants FCM sending rights to the default compute service account, deploys androidPush and androidNotify, and publishes a separate site at https://machinefacile-d94c9-android.web.app/ with an APK and SHA-256 checksum. The main Hosting site stays unchanged. Keep android-client.json available for subsequent functions deployments or regenerate with the script.

Back up ~/.machinefacile-android privately in encrypted storage immediately. Keep both files for updates and increment versionCode in android/build.gradle for each release. Uninstall any separately signed pilot before installing this release.

The Android app loads the production website and uses the same accounts and machine data. Use Android 8+ with current WebView and Google Play services. Sign in, allow notifications and tap Tester la notification. Test completion with the phone locked and availability with another account watching for three hours. Completion depends on the existing reminder job. Offline devices, disabled permissions and force-stopping can prevent delivery. Recheck the Android bridge after changes to the website controls or Firebase SDK.
