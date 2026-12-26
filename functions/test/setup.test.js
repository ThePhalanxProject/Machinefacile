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
        assert.equal(p.tax_behavior, "inclusive");
        assert.equal(p.product_data.tax_code, "txcd_10103000");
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
        list: async () => ({ data: [] }),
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

test("live merchant validation precedes Stripe writes", async () => {
  const account = { id: "acct_demo", country: "FR", business_type: "individual",
    charges_enabled: true, payouts_enabled: true, capabilities: { card_payments: "active" } };
  const run = (changes) => provision({
    accounts: { retrieve: async () => ({ ...account, ...changes }) },
    prices: { list: async () => { throw Error("price lookup"); } },
  }, "demo-mf", "live", null, account.id);
  await assert.rejects(run({ id: "acct_other" }), /mismatch/);
  await assert.rejects(run({ business_type: "company" }), /sole proprietor/);
  await assert.rejects(run({ payouts_enabled: false }), /activation/);
  await assert.rejects(run({ charges_enabled: false }), /activation/);
  await assert.rejects(run({}), /price lookup/);
});

test("only confirmed French live billing uses the VAT exemption", () => {
  const { taxOptions } = require("../tax");
  assert.throws(() => taxOptions({ mode: "live" }), /Confirm/);
  const live = taxOptions({ mode: "live", account: "acct_demo", tax: "franchise-FR" });
  assert.equal(live.automatic_tax.enabled, false);
  assert.match(live.customer.invoice_settings.footer, /TVA non applicable/);
  assert.deepEqual(taxOptions({ mode: "test" }), { automatic_tax: { enabled: true }, customer: {} });
});

test("restricted and standard server keys are isolated by mode", () => {
  const { matchesKey } = require("../stripe-key");
  for (const mode of ["test", "live"]) {
    for (const prefix of ["rk", "sk"]) {
      const key = prefix + "_" + mode + "_example";
      assert.equal(matchesKey(key, mode), true);
      assert.equal(matchesKey(key, mode === "test" ? "live" : "test"), false);
    }
    for (const invalid of ["rk_live_", "pk_live_example", "sk_org_live_example", "rk_test_a b", null])
      assert.equal(matchesKey(invalid, mode), false);
  }
});
