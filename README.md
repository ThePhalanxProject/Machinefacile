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

## Stripe sandbox first

1. Create two recurring EUR prices, €1 every month and €10 every year. Enable the customer portal, payment method updates and cancellation at period end. Keep price switching disabled during the pilot.
2. Create functions/.env locally with these two lines, substituting the price IDs.

```dotenv
MONTH_PRICE=price_REPLACE_MONTH
YEAR_PRICE=price_REPLACE_YEAR
```

3. In Stripe, create a snapshot webhook destination for https://europe-west1-YOUR_PROJECT_ID.cloudfunctions.net/stripeWebhook with invoice.paid, invoice.payment_failed, customer.subscription.updated and customer.subscription.deleted. Use the same sandbox for prices, secret key and webhook signing secret.
4. Enter the Stripe secret API key and signing secret only at the CLI prompts. Never commit credentials or paste them in issues.

```sh
firebase functions:secrets:set STRIPE_SECRET_KEY --project "$PROJECT"
firebase functions:secrets:set STRIPE_WEBHOOK_SECRET --project "$PROJECT"
npm --prefix functions pkg set config.stripeEnabled=true --json
firebase deploy --project "$PROJECT" --only functions,hosting,firestore:rules
```

Keep the stripeEnabled flag set in every checkout used for full deployments after enabling payments. A full deployment without the flag can propose deleting the billing functions.

5. Check the deployed webhook URL and delivery logs. Access is granted by a verified webhook after retrieving an active subscription with a paid invoice. A return from Checkout alone grants nothing. A failed renewal does not extend access. An abandoned checkout can be resumed on the same plan. Changing plans may take up to 35 minutes while it expires.
6. Test both prices, cancellation, failed renewal and payment recovery. Use separate Firebase projects for sandbox and live data. Repeat the setup with live prices and secrets only after checking the payment flow, seller details, terms, privacy information, support and tax settings. No live credentials are included.

## Automated checks

Run from the root with Java 21 and Firebase CLI installed. The tests use demo-mf and local Firestore. Without the emulator, npm test skips database tests.

```sh
firebase emulators:exec --only firestore --project demo-mf "npm --prefix functions test"
```

Test on two real phones before inviting residents. Start the same machine simultaneously, try a non-owner release, confirm the owner can release after expiry, test admin override and verify reminders with both screens locked. Check account recovery, reused admin invitations, and blocked access from a second residence. No automatic invitation expiry is configured.
