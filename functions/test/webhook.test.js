const test = require("node:test");
const assert = require("node:assert/strict");
const Stripe = require("stripe");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
test("signed sandbox events, invalid signatures and environment isolation", async () => {
  const configPath = path.resolve(__dirname, "../stripe-enabled.json");
  const original = require.cache[configPath];
  const resolver = require("node:module");
  const resolve = resolver._resolveFilename;
  const signing = randomUUID();
  process.env.MF_STRIPE_TEST = JSON.stringify({
    key: "sk_test_" + randomUUID(),
    signature: signing,
  });
  process.env.GCLOUD_PROJECT = "demo-mf";
  // Inject a test-only config without reading or writing deployment files.
  resolver._resolveFilename = function (file, ...args) {
    if (file === "./stripe-enabled.json") return configPath;
    return resolve.call(this, file, ...args);
  };
  require.cache[configPath] = { exports: { project: "demo-mf", mode: "test" } };
  try {
    const { stripeWebhook, billing } = require("../billing");
    assert.deepEqual(billing.__endpoint.secretEnvironmentVariables, [
      { key: "MF_STRIPE_TEST" },
    ]);
    const send = async (livemode, secret) => {
      const payload = JSON.stringify({
        type: "invoice.paid",
        livemode,
        data: { object: {} },
      });
      const header = Stripe.webhooks.generateTestHeaderString({
        payload,
        secret,
      });
      let status;
      const req = {
        method: "POST",
        rawBody: Buffer.from(payload),
        headers: { "stripe-signature": header },
      };
      await stripeWebhook(req, {
        sendStatus: (code) => {
          status = code;
        },
      });
      return status;
    };
    assert.equal(await send(false, signing), 200);
    assert.equal(await send(false, randomUUID()), 400);
    assert.equal(await send(true, signing), 400);
  } finally {
    resolver._resolveFilename = resolve;
    if (original) require.cache[configPath] = original;
    else delete require.cache[configPath];
  }
});
