const { digest } = require("./laundry");

// Brevo requires a UUID. Keep it stable for retries of one event per user.
function deliveryId(eventId, uid) {
  const hex = digest(JSON.stringify([eventId, uid]));
  const variant = (8 | (parseInt(hex[16], 16) & 3)).toString(16);
  return [
    hex.slice(0, 8), hex.slice(8, 12), "4" + hex.slice(13, 16),
    variant + hex.slice(17, 20), hex.slice(20, 32),
  ].join("-");
}

function eventKind(before, after) {
  if (before.owner && !after.owner && after.status === "free") return "free";
  if (after.owner && after.status === "ready" && after.alertedAt &&
      before.alertedAt !== after.alertedAt && before.cycle === after.cycle)
    return after.snoozes ? "reminder" : "ready";
}

function report(entry) {
  console.log(JSON.stringify({ component: "machine-mail", ...entry }));
}

async function deliver(event, { db, auth, send, now = Date.now, log = report }) {
  const { building, id } = event.params;
  const before = event.data.before.data(), after = event.data.after.data();
  const kind = eventKind(before, after);
  const updated = event.data.after.updateTime;
  const at = updated.toMillis();
  // Retry only while the alert is still useful.
  const record = (outcome, extra = {}) => log({ kind: kind || "update", outcome, ...extra });
  if (!kind) {
    if (after.status === "ready" && after.reminderAt > at)
      record("snoozed");
    else if (after.status === "running") record("waiting_for_timer");
    return;
  }
  if (now() - at > 300000) return record("expired");
  if (kind === "free" && before.end && before.end <= at && !before.alertedAt)
    record("released_before_scheduler");
  const room = db.doc("buildings/" + building);
  const machine = room.collection("machines").doc(id);
  const recipients = [];
  if (kind === "free") {
    const watchers = await room.collection("watchers").where("until", ">", now()).get();
    for (const w of watchers.docs) {
      if (w.id !== before.owner && (w.data().since || 0) <= at) recipients.push(w.id);
    }
  } else recipients.push(after.owner);

  record("candidates", { count: recipients.length });
  async function one(uid) {
    const label = (after.type === "dryer" ? "Sèche-linge " : "Lave-linge ") + id;
    const subject = kind === "free" ? label + " disponible" :
      (kind === "reminder" ? "Rappel · " : "") + label + " · Cycle terminé";
    const text = kind === "free"
      ? "La machine vient de se libérer. Vérifiez sa disponibilité dans l’application."
      : "Votre linge est prêt. Pensez à le récupérer puis à libérer la machine dans l’application.";
    return sendTo(uid, building, kind, event.id, subject, text, {db,auth,send,log,now}, async () => {
      const current = await machine.get();
      const state = current.data();
      if (now() - at > 300000) return false;
      if (kind === "free") return current.updateTime?.isEqual(updated);
      return state?.status === "ready" && state.owner === uid && state.cycle === after.cycle &&
        state.alertedAt === after.alertedAt && state.reminderAt === after.reminderAt;
    });
  }
  let failed = false;
  for (let i = 0; i < recipients.length; i += 5) {
    const results = await Promise.allSettled(recipients.slice(i, i + 5).map(one));
    for (const r of results) if (r.status === "rejected") {
      const code = String(r.reason?.code || "network");
      record("failed", { severity: "ERROR", code: /^[a-z0-9_/-]{1,60}$/i.test(code) ? code : "unknown",
        reason: r.reason?.providerReason || "unspecified" });
      failed = true;
    }
  }
  if (failed) throw Error("Retry email alerts");
}

async function sendTo(uid, building, kind, key, subject, text, deps, stillValid) {
    const {db, auth, send, log = report, now = Date.now} = deps;
    const record = outcome => log({kind, outcome});
    const profile = (await db.doc("users/" + uid).get()).data();
    if (profile?.building !== building) return record("profile_mismatch");
    if (kind === "overdue" ? profile.admin !== true : profile.emailAlerts === false) return record("disabled");
    if (kind === "free" && !(profile.watchUntil > now())) return record("watch_expired");
    let user;
    try {
      user = await auth.getUser(uid);
    } catch (e) {
      if (e.code === "auth/user-not-found") return record("missing_account");
      throw e;
    }
    if (!user.emailVerified || !user.email || user.disabled) return record("inactive_or_unverified");
    if (!await stillValid()) return record("superseded");
    const result = await send({
      to: [{ email: user.email }],
      subject: "Machinefacile · " + subject,
      textContent: subject + "\n\n" + text + "\n\nOuvrir Machinefacile :\nhttps://machinefacile-d94c9.web.app/",
      headers: { idempotencyKey: deliveryId(key, uid) },
    });
    record(result === "duplicate" ? "duplicate" : "accepted");
  }

module.exports = { eventKind, deliver, deliveryId, report, sendTo };

async function sendBrevo(message, config, request = fetch) {
  const response = await request("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": config.key, "Content-Type": "application/json" },
    body: JSON.stringify({ ...message, sender: { name: "Machinefacile", email: config.sender } }),
    signal: AbortSignal.timeout(10000),
  });
  if (response.ok) return;
  const error = await response.json().catch(() => ({}));
  if (error.code === "duplicate_parameter") return "duplicate";
  // Never log a provider message, which could contain credentials or addresses.
  const reasons = [
    [/idempotency|uuid/i, "idempotency_key"],
    [/IP address|unrecognised IP|unrecognized IP/i, "ip_restriction"],
    [/sender|from address/i, "sender"],
    [/recipient|to address/i, "recipient"],
    [/activat|suspend|account.*blocked/i, "account_status"],
    [/credits|quota/i, "quota"],
  ];
  const reason = reasons.find(([pattern]) => pattern.test(error.message || ""))?.[1]
    || (/^[a-z_]{1,48}$/.test(error.code) ? error.code : "unknown");
  throw Object.assign(Error("Email delivery failed"), { code: response.status, providerReason: reason });
}
module.exports.sendBrevo = sendBrevo;
