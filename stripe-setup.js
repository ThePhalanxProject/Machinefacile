// Run via stripe-setup.sh from the repository root.
const Stripe = require("./functions/node_modules/stripe");
const { matchesKey } = require("./functions/stripe-key");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const apiVersion = "2025-08-27.basil";
async function provision(stripe, project, mode, save, expectedAccount) {
  assert(["test", "live"].includes(mode));
  if (mode === "live") {
    const a = await stripe.accounts.retrieve();
    assert(expectedAccount && a.id === expectedAccount, "Stripe account ID mismatch.");
    assert(a.country === "FR" && (a.business_type === "individual" ||
      (a.business_type === "company" && a.company?.structure === "sole_proprietorship")),
      "Verify the French sole proprietor account in Stripe.");
    assert(a.charges_enabled && a.payouts_enabled && a.capabilities?.card_payments === "active",
      "Complete Stripe activation for card payments and payouts.");
  }
  const name = "machinefacile_" + project.replaceAll("-", "_");
  const url =
    "https://europe-west1-" + project + ".cloudfunctions.net/stripeWebhook";
  const config = { project, mode };
  if (mode === "live") Object.assign(config, { account: expectedAccount, tax: "franchise-FR" });
  const once = (key) => ({ idempotencyKey: name + "_" + key + "_v1" });
  for (const plan of ["month", "year"]) {
    const lookup_key = name + "_" + plan;
    const amount = plan === "month" ? 100 : 1000;
    const list = await stripe.prices.list({
      lookup_keys: [lookup_key],
      limit: 1,
    });
    const price =
      list.data[0] ||
      (await stripe.prices.create(
        {
          currency: "eur",
          tax_behavior: "inclusive",
          unit_amount: amount,
          recurring: { interval: plan },
          lookup_key,
          product_data: {
            tax_code: "txcd_10103000",
            name:
              "Machines faciles · " + (plan === "month" ? "Mensuel" : "Annuel"),
          },
        },
        once(plan),
      ));
    assert(
      price.active &&
        price.unit_amount === amount &&
        price.currency === "eur" &&
        price.tax_behavior === "inclusive" &&
        price.recurring.interval === plan &&
        price.recurring.interval_count === 1 &&
        price.livemode === (mode === "live"),
      "Unexpected Stripe price",
    );
    config[plan] = price.id;
  }
  const available = await stripe.billingPortal.configurations.list({
    active: true,
    limit: 100,
  });
  const portal =
    available.data.find(
      (p) =>
        p.metadata?.project === project &&
        p.default_return_url === "https://" + project + ".web.app/" &&
        p.features.subscription_cancel.enabled &&
        p.features.subscription_cancel.mode === "at_period_end" &&
        p.features.invoice_history.enabled &&
        p.features.payment_method_update.enabled,
    ) ||
    (await stripe.billingPortal.configurations.create(
      {
        metadata: { project },
        business_profile: {
          headline: "Gérez votre abonnement Machines faciles",
        },
        default_return_url: "https://" + project + ".web.app/",
        features: {
          payment_method_update: { enabled: true },
          invoice_history: { enabled: true },
          subscription_cancel: { enabled: true, mode: "at_period_end" },
        },
      },
      once("portal"),
    ));
  config.portal = portal.id;
  const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
  const found = endpoints.data.find((e) => e.url === url);
  if (found)
    throw Error(
      "Webhook already exists. Keep the existing secret and configuration. See README.md.",
    );
  const hook = await stripe.webhookEndpoints.create({
    url,
    api_version: apiVersion,
    enabled_events: [
      "invoice.paid",
      "invoice.payment_failed",
      "customer.subscription.updated",
      "customer.subscription.deleted",
    ],
  });
  try {
    assert(hook.secret && hook.livemode === (mode === "live"));
    await save(config, hook.secret);
  } catch (e) {
    await stripe.webhookEndpoints.del(hook.id);
    throw e;
  }
}
async function run() {
  const [mode, project] = process.argv.slice(2);
  assert(["live", "test"].includes(mode) && project === "machinefacile-d94c9");
  const key = fs.readFileSync(0, "utf8").trim();
  if (!matchesKey(key, mode))
    throw Error("Use an rk_ or sk_ server key matching the selected mode.");
  const stripe = new Stripe(key, { apiVersion });
  if (key.startsWith("rk_")) {
    // Check runtime read access before creating resources. Do not log results.
    await stripe.subscriptions.list({ limit: 1 });
    await stripe.invoices.list({ limit: 1 });
  }
  await provision(stripe, project, mode, (config, signature) => {
    const secret = "MF_STRIPE_" + mode.toUpperCase();
    const result = spawnSync(
      "firebase",
      [
        "functions:secrets:set",
        secret,
        "--project",
        project,
        "--data-file",
        "-",
        "--non-interactive",
      ],
      {
        stdio: ["pipe", "inherit", "inherit"],
        input: JSON.stringify({ key, signature }),
      },
    );
    if (result.status !== 0) throw Error("Firebase secret storage failed.");
    fs.writeFileSync("public/billing-mode.json", JSON.stringify({ mode }));
    fs.writeFileSync(
      "functions/stripe-enabled.json",
      JSON.stringify(config, null, 2) + "\n",
    );
  }, process.env.MF_ACCOUNT);
}
module.exports = { provision };
if (require.main === module)
  run().catch((e) => {
    console.error(
      String(e.message).replace(/(?:sk|rk|whsec)_[^\s]+/g, "[redacted]"),
    );
    process.exitCode = 1;
  });
