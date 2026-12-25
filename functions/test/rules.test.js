const test = require("node:test"),
  assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const host = process.env.FIRESTORE_EMULATOR_HOST;
test(
  "resident reads only own building, no direct writes",
  { skip: !host },
  async () => {
    const db = getFirestore(initializeApp({ projectId: "demo-mf" }));
    await db.doc("users/viewer").set({ building: "home" });
    const read = async (building, method = "GET") => {
      const encoded = (value) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const jwt =
        encoded({ alg: "none", typ: "JWT" }) +
        "." +
        encoded({
          sub: "viewer",
          user_id: "viewer",
          aud: "demo-mf",
          email_verified: true,
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 3600,
          firebase: { sign_in_provider: "password" },
        }) +
        ".";
      return (
        await fetch(
          "http://" +
            host +
            "/v1/projects/demo-mf/databases/(default)/documents/buildings/" +
            building +
            "/machines/W01",
          { method, headers: { Authorization: "Bearer " + jwt } },
        )
      ).status;
    };
    await db.doc("buildings/home/machines/W01").set({ status: "free" });
    assert.equal(await read("home"), 200);
    assert.equal(await read("other"), 403);
    assert.equal(await read("home", "DELETE"), 403);
  },
);
