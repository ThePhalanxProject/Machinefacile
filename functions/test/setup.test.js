const test = require("node:test");
const assert = require("node:assert/strict");
const { provision } = require("../../stripe-setup");
test("provision EUR plans, portal and webhook without a network or secret", async () => {
  const created = [],
    calls = [];
  const stripe = {
    prices: {
      list: async () => ({ data: [] }),
      create: async (p) => {
        created.push(p.unit_amount);
        return {
          ...p,
          id: "price_" + p.recurring.interval,
          active: true,
          livemode: false,
          recurring: { ...p.recurring, interval_count: 1 },
        };
      },
    },
    billingPortal: {
      configurations: {
        create: async (p) => {
          assert.equal(p.features.subscription_cancel.mode, "at_period_end");
          return { id: "bpc" };
        },
      },
    },
    webhookEndpoints: {
      list: async () => ({ data: [] }),
      create: async (p) => {
        calls.push(p.url);
        return { id: "ep", secret: "fake", livemode: false };
      },
      del: async (id) => calls.push(id),
    },
  };
  await provision(stripe, "demo-mf", "test", async (config, secret) => {
    assert.equal(config.year, "price_year");
    assert.equal(config.month, "price_month");
    assert.equal(secret, "fake");
  });
  assert.deepEqual(created, [100, 1000]);
  assert.equal(
    calls[0],
    "https://europe-west1-demo-mf.cloudfunctions.net/stripeWebhook",
  );
  await assert.rejects(
    provision(stripe, "demo-mf", "test", async () => {
      throw Error("save failed");
    }),
  );
  assert.equal(calls.at(-1), "ep");
});
