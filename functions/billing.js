const Stripe = require("stripe");
const { getFirestore } = require("firebase-admin/firestore");
const { onCall, onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { check, account } = require("./laundry");
const secret = defineSecret("STRIPE_SECRET_KEY"),
  signature = defineSecret("STRIPE_WEBHOOK_SECRET");
const origin = () => "https://" + process.env.GCLOUD_PROJECT + ".web.app";
function client() {
  check(secret.value().startsWith("sk_"), "Paiements non configurés.");
  return new Stripe(secret.value(), { apiVersion: "2025-08-27.basil" });
}
const { sync, valid, prices } = require("./entitlement");
exports.billing = onCall({ secrets: [secret] }, async (req) => {
  const uid = account(req),
    db = getFirestore(),
    u = db.doc("users/" + uid);
  const p = (await u.get()).data();
  check(p && !p.admin);
  const stripe = client(),
    plan = req.data.plan;
  let customer = p.customer;
  if (!customer) {
    customer = (
      await stripe.customers.create(
        { email: req.auth.token.email, metadata: { uid } },
        { idempotencyKey: "customer-" + uid },
      )
    ).id;
    await u.update({ customer });
  }
  const portal = async () => ({
    url: (
      await stripe.billingPortal.sessions.create({
        customer,
        return_url: origin(),
      })
    ).url,
  });
  if (plan === "portal") return portal();
  check(
    ["month", "year"].includes(plan) && prices()[plan],
    "Offre indisponible.",
  );
  const price = await stripe.prices.retrieve(prices()[plan]);
  check(valid(price, plan), "Tarif Stripe incorrect.");
  // Keep simultaneous requests on the same Checkout session until expiry.
  const lock = await db.runTransaction(async (tx) => {
    const current = (await tx.get(u)).data();
    check(current.paidUntil <= Date.now(), "Abonnement déjà actif.");
    if (current.pending?.until > Date.now()) {
      check(
        current.pending.plan === plan,
        "Un paiement est déjà ouvert. Réessayez après son expiration.",
      );
      return current.pending;
    }
    const next = { plan, until: Date.now() + 35 * 60000 };
    tx.update(u, { pending: next });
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
      payment_method_types: ["card"],
      customer,
      client_reference_id: uid,
      subscription_data: { metadata: { uid } },
      line_items: [{ price: price.id, quantity: 1 }],
      success_url: origin() + "/?payment=success",
      cancel_url: origin() + "/?payment=cancel",
      expires_at: Math.floor(lock.until / 1000),
    },
    { idempotencyKey: "checkout-" + uid + "-" + lock.until },
  );
  return { url: session.url };
});
exports.stripeWebhook = onRequest(
  { secrets: [secret, signature] },
  async (req, res) => {
    if (req.method !== "POST") return res.sendStatus(405);
    const stripe = client();
    let event;
    try {
      event = stripe.webhooks.constructEvent(
        req.rawBody,
        req.headers["stripe-signature"],
        signature.value(),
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
    const object = event.data.object;
    const id = event.type.startsWith("invoice.")
      ? object.parent?.subscription_details?.subscription || object.subscription
      : object.id;
    if (!id) return res.sendStatus(200);
    const sub = await stripe.subscriptions.retrieve(id, {
      expand: ["latest_invoice"],
    });
    await sync(sub);
    res.sendStatus(200);
  },
);
