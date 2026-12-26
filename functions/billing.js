const Stripe = require("stripe");
const { getFirestore } = require("firebase-admin/firestore");
const { onCall, onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { check, account } = require("./laundry");
const config = require("./stripe-enabled.json");
const tax = require("./tax").taxOptions(config);
const { matchesKey } = require("./stripe-key");
const sandbox = config.mode === "test";
const secret = defineSecret("MF_STRIPE_" + config.mode.toUpperCase());
const origin = () => "https://" + config.project + ".web.app";
function client() {
  const { key } = JSON.parse(secret.value());
  check(
    matchesKey(key, config.mode) &&
      process.env.GCLOUD_PROJECT === config.project,
    "Configuration Stripe incorrecte.",
  );
  return new Stripe(key, { apiVersion: "2025-08-27.basil" });
}
const { sync, valid } = require("./entitlement");
exports.billing = onCall(
  { secrets: [secret], invoker: "private" },
  async (req) => {
    const uid = account(req),
      db = getFirestore(),
      u = db.doc("users/" + uid);
    const p = (await u.get()).data();
    check(p, "Inscription requise.");
    check(
      sandbox ? p.admin : !p.admin,
      sandbox
        ? "Ouverture des abonnements prochainement."
        : "Les administrateurs sont exemptés.",
    );
    const customerField = sandbox ? "testCustomer" : "customer";
    const lockField = sandbox ? "testPending" : "pending";
    check(
      req.data.mode === config.mode,
      "Actualisez la page avant de continuer.",
    );
    const stripe = client(),
      plan = req.data.plan;
    let customer = p[customerField];
    if (!customer) {
      customer = (
        await stripe.customers.create(
          { email: req.auth.token.email, metadata: { uid }, ...tax.customer },
          { idempotencyKey: "customer-" + uid },
        )
      ).id;
      await u.update({ [customerField]: customer });
    }
    const portal = async () => ({
      url: (
        await stripe.billingPortal.sessions.create({
          customer,
          return_url: origin(),
          configuration: config.portal,
          locale: "fr",
        })
      ).url,
    });
    if (plan === "portal") return portal();
    check(
      ["month", "year"].includes(plan) && config[plan],
      "Offre indisponible.",
    );
    const price = await stripe.prices.retrieve(config[plan]);
    check(valid(price, plan, config), "Tarif Stripe incorrect.");
    // Keep simultaneous requests on the same Checkout session until expiry.
    const lock = await db.runTransaction(async (tx) => {
      const current = (await tx.get(u)).data();
      check(
        (sandbox ? current.testUntil || 0 : current.paidUntil) <= Date.now(),
        "Abonnement déjà actif.",
      );
      if (current[lockField]?.until > Date.now()) {
        check(
          current[lockField].plan === plan,
          "Un paiement est déjà ouvert. Réessayez après son expiration.",
        );
        return current[lockField];
      }
      const next = { plan, until: Date.now() + 35 * 60000 };
      tx.update(u, { [lockField]: next });
      return next;
    });
    const subs = await stripe.subscriptions.list({
      customer,
      status: "all",
      limit: 10,
    });
    if (
      subs.data.some(
        (s) => !["canceled", "incomplete_expired"].includes(s.status),
      )
    )
      return portal();
    const session = await stripe.checkout.sessions.create(
      {
        mode: "subscription",
        automatic_tax: tax.automatic_tax,
        billing_address_collection: "required",
        customer_update: { address: "auto" },
        locale: "fr",
        payment_method_types: ["card"],
        customer,
        client_reference_id: uid,
        subscription_data: { metadata: { uid, project: config.project } },
        line_items: [{ price: price.id, quantity: 1 }],
        success_url: origin() + "/?payment=success",
        cancel_url: origin() + "/?payment=cancel",
        expires_at: Math.floor(lock.until / 1000),
      },
      { idempotencyKey: "checkout-" + uid + "-" + lock.until },
    );
    return { url: session.url };
  },
);
exports.stripeWebhook = onRequest(
  { secrets: [secret], invoker: "private" },
  async (req, res) => {
    if (req.method !== "POST") return res.sendStatus(405);
    const stripe = client();
    let event;
    try {
      event = stripe.webhooks.constructEvent(
        req.rawBody,
        req.headers["stripe-signature"],
        JSON.parse(secret.value()).signature,
      );
    } catch {
      return res.sendStatus(400);
    }
    if (
      ![
        "invoice.paid",
        "invoice.payment_failed",
        "customer.subscription.updated",
        "customer.subscription.deleted",
      ].includes(event.type)
    )
      return res.sendStatus(200);
    if (event.livemode !== !sandbox) return res.sendStatus(400);
    const object = event.data.object;
    const id = event.type.startsWith("invoice.")
      ? object.parent?.subscription_details?.subscription || object.subscription
      : object.id;
    if (!id) return res.sendStatus(200);
    const sub = await stripe.subscriptions.retrieve(id, {
      expand: ["latest_invoice"],
    });
    if (sub.metadata.project === config.project) await sync(sub, config);
    res.sendStatus(200);
  },
);
