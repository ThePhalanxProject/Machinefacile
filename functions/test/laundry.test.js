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
      building = randomUUID(),
      room = db.doc("buildings/" + building);
    const washer = (id) => room.collection("machines").doc(id);
    const [a, b, c, admin] = Array.from({ length: 4 }, () => randomUUID());
    for (const uid of [a, b, c, admin]) {
      await db
        .doc("invitations/" + digest(uid))
        .set({ building, admin: uid === admin });
      await join(uid, { name: "Alex", code: uid });
      await assert.rejects(join(randomUUID(), { name: "Alex", code: uid }));
    }
    for (const id of ["W01", "W02", "D01"])
      await washer(id).set({
        type: id === "D01" ? "dryer" : "washer",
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
    await assert.rejects(start(a, "D01"));
    await race([start(a, "W01"), start(a, "W02")]);
    const id = (await washer("W01").get()).data().owner ? "W01" : "W02";
    const { cycle } = (await washer(id).get()).data();
    await assert.rejects(release(b, id, cycle));
    await assert.rejects(release(admin, id, "old"));
    await act(a, { action: "extend", id, cycle });
    await release(admin, id, cycle);
    await assert.rejects(start(a, id));
    await race([start(b, id), start(c, id)]);
    const m = (await washer(id).get()).data();
    await release(m.owner, id, m.cycle);
    await db.doc("users/" + a).update({ paidUntil: Date.now() + 60000 });
    await start(a, "D01");
    await db.doc("users/" + a).update({ paidUntil: 0 });
    await release(a, "D01", (await washer("D01").get()).data().cycle);
    await assert.rejects(start(a, "D01"));
    await act(admin, { action: "maintenance", id });
    await assert.rejects(start(admin, id));
  },
);
