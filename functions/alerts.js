const { digest } = require("./laundry");

function eventKind(before, after) {
  if (before.owner && !after.owner && after.status === "free") return "free";
  if (after.owner && after.status === "ready" && after.alertedAt &&
      before.alertedAt !== after.alertedAt && before.cycle === after.cycle)
    return after.snoozes ? "reminder" : "ready";
}

async function deliver(event, { db, auth, send, now = Date.now }) {
  const { building, id } = event.params;
  const before = event.data.before.data(), after = event.data.after.data();
  const kind = eventKind(before, after);
  const updated = event.data.after.updateTime;
  const at = updated.toMillis();
  // Retry only while the alert is still useful.
  if (!kind || now() - at > 300000) return;
  const room = db.doc("buildings/" + building);
  const machine = room.collection("machines").doc(id);
  const recipients = [];
  if (kind === "free") {
    const watchers = await room.collection("watchers").where("until", ">", now()).get();
    for (const w of watchers.docs) {
      if (w.id !== before.owner && (w.data().since || 0) <= at) recipients.push(w.id);
    }
  } else recipients.push(after.owner);

  async function one(uid) {
    const profile = (await db.doc("users/" + uid).get()).data();
    if (profile?.building !== building || profile.emailAlerts === false) return;
    if (kind === "free" && !(profile.watchUntil > now())) return;
    let user;
    try {
      user = await auth.getUser(uid);
    } catch (e) {
      if (e.code === "auth/user-not-found") return;
      throw e;
    }
    if (!user.emailVerified || !user.email || user.disabled) return;
    const current = await machine.get();
    if (!current.updateTime?.isEqual(updated) || now() - at > 300000) return;
    const label = (after.type === "dryer" ? "Sèche-linge " : "Lave-linge ") + id;
    const subject = kind === "free" ? label + " disponible" :
      (kind === "reminder" ? "Rappel · " : "") + label + " · Cycle terminé";
    const text = kind === "free"
      ? "La machine vient de se libérer. Vérifiez sa disponibilité dans l’application."
      : "Votre linge est prêt. Pensez à le récupérer puis à libérer la machine dans l’application.";
    await send({
      to: [{ email: user.email }],
      subject: "Machinefacile · " + subject,
      textContent: subject + "\n\n" + text + "\n\nOuvrir Machinefacile ou désactiver les alertes par e-mail :\nhttps://machinefacile-d94c9.web.app/",
      headers: { idempotencyKey: digest(event.id + ":" + uid) },
    });
  }
  let failed = false;
  for (let i = 0; i < recipients.length; i += 5) {
    const results = await Promise.allSettled(recipients.slice(i, i + 5).map(one));
    for (const r of results) if (r.status === "rejected") {
      console.error("Email alert failed", r.reason?.code || "network");
      failed = true;
    }
  }
  if (failed) throw Error("Retry email alerts");
}

module.exports = { eventKind, deliver };

async function sendBrevo(message, config, request = fetch) {
  const response = await request("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": config.key, "Content-Type": "application/json" },
    body: JSON.stringify({ ...message, sender: { name: "Machinefacile", email: config.sender } }),
    signal: AbortSignal.timeout(10000),
  });
  if (response.ok) return;
  const error = await response.json().catch(() => ({}));
  if (error.code === "duplicate_parameter") return;
  throw Object.assign(Error("Email delivery failed"), { code: response.status });
}
module.exports.sendBrevo = sendBrevo;
