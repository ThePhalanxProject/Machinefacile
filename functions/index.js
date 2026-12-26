const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { setGlobalOptions } = require("firebase-functions/v2");
const { onCall } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { act, join, account } = require("./laundry");
initializeApp();
setGlobalOptions({ region: "europe-west1", maxInstances: 5 });
const db = getFirestore();
exports.join = onCall((req) => join(account(req), req.data));
exports.laundry = onCall((req) => act(account(req), req.data));
// Firebase discovers secret parameters before applying the CLI's --only filter.
// Keep the Stripe module unloaded until this deployment opts into billing.
if (require("node:fs").existsSync(__dirname + "/stripe-enabled.json")) {
  Object.assign(exports, require("./billing"));
}

async function notify(uid, body, tag) {
  const ref = db.doc("devices/" + uid);
  const token = (await ref.get()).data()?.token;
  if (!token) return;
  try {
    await getMessaging().send({
      token,
      data: { body, tag },
      webpush: { headers: { TTL: "300" } },
    });
  } catch (e) {
    console.warn("Push failed", e.code);
  }
}
exports.remind = onSchedule("every 1 minutes", async () => {
  await Promise.all([processReminders(), require("./deadlines").checkOverdue(db)]);
});

async function processReminders() {
  const due = await db
    .collection("reminders")
    .where("due", "<=", Date.now())
    .limit(100)
    .get();
  await Promise.all(
    due.docs.map(async (job) => {
      const target = await db.runTransaction(async (tx) => {
        const task = (await tx.get(job.ref)).data();
        if (!task || task.due > Date.now()) return;
        const ref = db.doc(
          "buildings/" + task.building + "/machines/" + task.id,
        );
        const m = (await tx.get(ref)).data();
        tx.delete(job.ref);
        if (m?.cycle !== job.id) return;
        tx.update(ref, { status: "ready", alertedAt: task.due });
        return { uid: m.owner, id: task.id };
      });
      if (target)
        await notify(
          target.uid,
          target.id + " · Votre linge est prêt à récupérer.",
          job.id,
        );
    }),
  );
}
exports.available = onDocumentUpdated(
  "buildings/{building}/machines/{id}",
  async (e) => {
    const before = e.data.before.data(),
      after = e.data.after.data();
    if (!before.owner || after.status !== "free") return;
    const room = db.doc("buildings/" + e.params.building);
    const list = await room
      .collection("watchers")
      .where("until", ">", Date.now())
      .get();
    await Promise.all(
      list.docs
        .filter((w) => w.id !== before.owner)
        .map((w) => notify(w.id, e.params.id + " est libre.", e.id)),
    );
  },
);

// Opt in only after configuring the sender in this checkout.
if (require("node:fs").existsSync(__dirname + "/email-enabled.json")) {
  const { getAuth } = require("firebase-admin/auth");
  const { deliver, sendBrevo } = require("./alerts");
  const { getFunctions } = require("firebase-admin/functions");
  const { onRequest } = require("firebase-functions/v2/https");
  const { scheduleCycle, deadline, fallbackJob } = require("./deadlines");
  const { eventKind } = require("./alerts");
  const { serviceAccount, uri } = require("./email-enabled.json");
  const deps = {
    db, auth: getAuth(),
    send: (message) => sendBrevo(message, JSON.parse(process.env.MF_MAIL)),
  };
  exports.cyclemail = onRequest({
    serviceAccount, invoker: "private", secrets: ["MF_MAIL"], timeoutSeconds: 120,
  }, async (req, res) => {
    const job = req.body?.data;
    if (req.method !== "POST" || req.get("X-CloudTasks-QueueName") !== "cyclemail" ||
        !["ready", "overdue"].includes(job?.kind) || !Number.isSafeInteger(job.end) ||
        !/^[WD][0-9]{2}$/.test(job.id) || !/^[a-f0-9-]{36}$/.test(job.cycle) ||
        typeof job.building !== "string" || job.building.includes("/")) return res.sendStatus(400);
    try {
      await deadline(job, deps);
      res.sendStatus(204);
    } catch (e) {
      console.error("Cycle email failed", job.kind, e.code || "network", e.providerReason || "");
      res.sendStatus(500);
    }
  });
  exports.emailAlerts = onDocumentUpdated({
    document: "buildings/{building}/machines/{id}",
    secrets: ["MF_MAIL"],
    serviceAccount,
    retry: true,
    timeoutSeconds: 120,
  }, async (event) => {
    const backup = fallbackJob(event);
    if (backup) return deadline(backup, deps);
    if (!uri) return deliver(event, deps);
    const before = event.data.before.data(), after = event.data.after.data();
    if (after.status === "running") {
      const queue = getFunctions().taskQueue("locations/europe-west1/functions/cyclemail");
      await scheduleCycle(event, queue, uri);
      return;
    }
    // The existing one-minute scheduler remains a fallback. Both routes use
    // the same per-cycle Brevo key so a retry cannot send a second copy.
    if (eventKind(before, after) === "ready") {
      return deadline({ ...event.params, cycle: after.cycle, end: after.end, kind: "ready" }, deps);
    }
    return deliver(event, deps);
  });
}

const android = require("./android");
exports.androidPush = onCall({ invoker: "private" }, async req => {
  const uid = account(req);
  if (req.data?.action === "config") {
    // Public Android SDK identifiers only. No service credentials.
    const {appId,apiKey} = require("./android-client.json");
    return {appId,apiKey};
  }
  const device = await android.register(db, uid, req.data);
  if (device) {
    const test = android.message(device, "test", "", require("node:crypto").randomUUID());
    await getMessaging().send(test);
  }
  return { ok: true };
});
exports.androidNotify = onDocumentUpdated({
  document: "buildings/{building}/machines/{id}", retry: true,
}, event => android.notifyAndroid(event, db, getMessaging()));
