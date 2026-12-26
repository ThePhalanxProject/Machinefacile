const test = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { valid, sync } = require("../entitlement");
const { randomUUID } = require("node:crypto");
process.env.MONTH_PRICE = "price_m";
process.env.YEAR_PRICE = "price_y";
const price = {
  currency: "eur",
  tax_behavior: "inclusive",
  unit_amount: 100,
  recurring: { interval: "month", interval_count: 1 },
  id: "price_m",
};
test("only the configured €1 monthly and €10 annual prices qualify", () => {
  assert.ok(valid(price, "month"));
  assert.ok(!valid({ ...price, tax_behavior: "exclusive" }, "month"));
  assert.ok(
    valid(
      {
        ...price,
        id: "price_y",
        unit_amount: 1000,
        recurring: { interval: "year", interval_count: 1 },
      },
      "year",
    ),
  );
  assert.ok(!valid({ ...price, unit_amount: 101 }, "month"));
  assert.ok(!valid({ ...price, currency: "usd" }, "month"));
  assert.ok(!valid(price, "year"));
});
test(
  "unpaid, mismatched and repeated Stripe updates",
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    initializeApp({ projectId: "demo-mf" });
    const uid = randomUUID(),
      u = getFirestore().doc("users/" + uid);
    await u.set({ customer: "owner", paidUntil: 0 });
    const end = Math.floor(Date.now() / 1000) + 3600;
    const sub = {
      metadata: { uid },
      items: { data: [{ price, current_period_end: end }] },
      status: "active",
      id: "sub_x",
      customer: "owner",
      cancel_at_period_end: false,
      latest_invoice: { status: "open" },
    };
    const until = async () => (await u.get()).data().paidUntil;
    await sync(sub);
    assert.equal(await until(), 0);
    sub.latest_invoice.status = "paid";
    await sync({ ...sub, customer: "other" });
    assert.equal(await until(), 0);
    await sync(sub);
    await sync(sub);
    assert.equal(await until(), end * 1000);
    await sync({ ...sub, status: "past_due" });
    assert.equal(await until(), end * 1000);
    await sync({ ...sub, status: "canceled" });
    assert.ok((await until()) <= Date.now());
  },
);
test(
  "sandbox cannot credit real access or consume either trial",
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const uid = randomUUID(),
      u = getFirestore().doc("users/" + uid);
    await u.set({
      admin: true,
      testCustomer: "fake",
      paidUntil: 0,
      used: false,
      dryerUsed: false,
    });
    const sub = {
      id: "sub_test",
      metadata: { uid },
      customer: "fake",
      livemode: false,
      status: "active",
      latest_invoice: { status: "paid" },
      cancel_at_period_end: false,
      items: { data: [{ price, current_period_end: 2000000000 }] },
    };
    await sync(sub, { mode: "test", month: price.id });
    const result = (await u.get()).data();
    assert.equal(result.testUntil, 2000000000000);
    assert.equal(result.paidUntil, 0);
    assert.equal(result.used, false);
    assert.equal(result.dryerUsed, false);
    await sync(
      { ...sub, status: "canceled" },
      { mode: "test", month: price.id },
    );
    assert.equal((await u.get()).data().testUntil, 0);
  },
);
