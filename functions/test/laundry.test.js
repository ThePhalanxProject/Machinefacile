const test = require("node:test"),
  assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { join, act, digest, account } = require("../laundry");
const { randomUUID } = require("node:crypto");
test("requires a verified account", () =>
  assert.throws(() => account({ auth: { token: {} } })));
test(
  "invitations, concurrent claims, entitlement, cycle ownership and admin",
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    initializeApp({ projectId: "demo-mf" });
    const db = getFirestore(),
      building = "residence01",
      room = db.doc("buildings/" + building);
    const washer = (id) => room.collection("machines").doc(id);
    const [a, b, c, admin] = Array.from({ length: 4 }, () => randomUUID());
    await room.set({created: Date.now()});
    await join(a, { name: "Alex", admin: true, building: "other", paidUntil: 9999999999999 });
    const profile = (await db.doc("users/" + a).get()).data();
    assert.equal(profile.admin, false);
    assert.equal(profile.building, building);
    assert.equal(profile.paidUntil, 0);
    await join(b, { name: "Bob", code: "" });
    await join(c, { name: "Cam" });
    await assert.rejects(join(admin, { name: "Sam", code: "invalid" }));
    const invite = db.doc("invitations/" + digest(admin));
    await invite.set({building, admin: false});
    await assert.rejects(join(admin, {name: "Sam", code: admin}));
    await invite.set({building, admin: true});
    await join(admin, {name: "Sam", code: admin});
    await assert.rejects(join(randomUUID(), {name: "Sam", code: admin}));
    for (const id of ["W01", "W02", "D01", "D02"])
      await washer(id).set({
        type: id.startsWith("D") ? "dryer" : "washer",
        status: "free",
        owner: null,
      });
    const start = (uid, id) => act(uid, { action: "start", id, minutes: 30 });
    const release = (uid, id, cycle) =>
      act(uid, { action: "release", cycle, id });
    const race = async (tasks) =>
      assert.equal(
        (await Promise.allSettled(tasks)).filter(
          (r) => r.status === "fulfilled",
        ).length,
        1,
      );
    // Dryer first, with two competing requests.
    await race([start(a, "D01"), start(a, "D02")]);
    const dryer = (await washer("D01").get()).data().owner ? "D01" : "D02";
    await release(a, dryer, (await washer(dryer).get()).data().cycle);
    await assert.rejects(start(a, "D01"));
    await race([start(a, "W01"), start(a, "W02")]);
    const id = (await washer("W01").get()).data().owner ? "W01" : "W02";
    const { cycle } = (await washer(id).get()).data();
    await assert.rejects(release(b, id, cycle));
    await assert.rejects(release(admin, id, "old"));
    await act(a, { action: "extend", id, cycle });
    await release(admin, id, cycle);
    await assert.rejects(join(a, {name: "Reset"}));
    await assert.rejects(start(a, id));
    await race([start(b, id), start(c, id)]);
    const m = (await washer(id).get()).data();
    await release(m.owner, id, m.cycle);
    // A pre-upgrade account with a used wash still has one free dry.
    const legacy = randomUUID();
    await db.doc("users/" + legacy).set({building, name: "Lou", used: true, paidUntil: 0});
    await assert.rejects(start(legacy, "W01"));
    await start(legacy, "D01");
    await release(legacy, "D01", (await washer("D01").get()).data().cycle);
    await assert.rejects(start(legacy, "D02"));
    await db.doc("users/" + a).update({ paidUntil: Date.now() + 60000 });
    await start(a, "D01");
    await db.doc("users/" + a).update({ paidUntil: 0 });
    await release(a, "D01", (await washer("D01").get()).data().cycle);
    await assert.rejects(start(a, "D01"));
    await act(admin, { action: "maintenance", id });
    await assert.rejects(start(admin, id));
  },
);
