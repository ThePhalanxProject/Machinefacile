const { getFirestore } = require("firebase-admin/firestore");
const prices = () => ({
  month: process.env.MONTH_PRICE,
  year: process.env.YEAR_PRICE,
});
function valid(price, plan, expected = prices()) {
  return (
    price?.id &&
    price.id === expected[plan] &&
    price.active !== false &&
    price.recurring?.interval === plan &&
    price.recurring.interval_count === 1 &&
    price.currency === "eur" &&
    price.tax_behavior === "inclusive" &&
    price.unit_amount === (plan === "year" ? 1000 : 100)
  );
}
async function sync(sub, config = prices()) {
  const sandbox = config.mode === "test";
  if (config.mode && sub.livemode !== !sandbox) return;
  if (sub.items.data.length !== 1) return;
  const id = sub.id;
  const uid = sub.metadata.uid,
    item = sub.items.data[0],
    plan = item.price.recurring?.interval;
  if (
    !uid ||
    !["month", "year"].includes(plan) ||
    !valid({ ...item.price, active: true }, plan, config)
  )
    return;
  const db = getFirestore(),
    u = db.doc("users/" + uid);
  await db.runTransaction(async (tx) => {
    const p = (await tx.get(u)).data();
    if (!p || p[sandbox ? "testCustomer" : "customer"] !== sub.customer) return;
    if (sandbox) {
      if (!p.admin) return;
      if (sub.status === "active" && sub.latest_invoice?.status === "paid") {
        tx.update(u, {
          testSubscription: id,
          testPlan: plan,
          testUntil: item.current_period_end * 1000,
          testPending: null,
          testCancel: sub.cancel_at_period_end,
        });
      } else if (p.testSubscription === id && sub.status === "canceled") {
        tx.update(u, {
          testUntil: 0,
          testSubscription: null,
          testCancel: false,
        });
      }
      return;
    }
    if (p.admin) return;
    if (sub.status === "active" && sub.latest_invoice?.status === "paid") {
      tx.update(u, {
        used: true,
        dryerUsed: true,
        subscription: id,
        plan,
        paidUntil: Math.max(p.paidUntil, item.current_period_end * 1000),
        pending: null,
        cancelAtEnd: sub.cancel_at_period_end,
      });
    } else if (p.subscription === id && sub.status === "canceled") {
      tx.update(u, {
        paidUntil: Math.min(Date.now(), p.paidUntil),
        subscription: null,
        cancelAtEnd: false,
      });
    }
    // Failed invoices never advance paidUntil. Already paid time is preserved.
  });
}
module.exports = { sync, valid, prices };
