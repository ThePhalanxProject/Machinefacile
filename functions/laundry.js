const { getFirestore } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");
const { randomUUID, createHash } = require("node:crypto");
const minute = 60000;
const digest = (s) => createHash("sha256").update(s).digest("hex");
function check(ok, msg = "Action non autorisée.", code = "permission-denied") {
  if (!ok) throw new HttpsError(code, msg);
}
function account(req) {
  check(req.auth?.token.email_verified, "Validez votre adresse e-mail.");
  return req.auth.uid;
}
async function join(uid, { code = "", name } = {}) {
  const db = getFirestore();
  const user = db.doc("users/" + uid);
  check(typeof name === "string" && name.trim() && name.length <= 24,
    "Saisissez un prénom ou un pseudo de 24 caractères maximum.", "invalid-argument");
  check(typeof code === "string" && code.length <= 128, "Code administrateur invalide.");
  const invitation = code.trim() ? db.doc("invitations/" + digest(code.trim())) : null;
  return db.runTransaction(async (tx) => {
    // Never trust a client-supplied building, role or subscription.
    let building = "residence01";
    const profile = await tx.get(user);
    check(!profile.exists, "Compte déjà inscrit. Actualisez la page.");
    if (invitation) {
      const invite = (await tx.get(invitation)).data();
      check(invite?.admin === true, "Code administrateur invalide ou déjà utilisé.");
      building = invite.building;
    }
    const room = await tx.get(db.doc("buildings/" + building));
    check(room.exists, "Résidence indisponible. Contactez l’administrateur.", "unavailable");
    tx.create(user, {
      building,
      admin: Boolean(invitation),
      name: name.trim(),
      used: false,
      dryerUsed: false,
      paidUntil: 0,
      watchUntil: 0,
    });
    if (invitation) tx.delete(invitation);
    return { ok: true };
  });
}
async function act(uid, data) {
  const db = getFirestore(),
    u = db.doc("users/" + uid);
  const { action, id, minutes, cycle, token } = data;
  return db.runTransaction(async (tx) => {
    const p = (await tx.get(u)).data();
    check(p, "Compte non inscrit.");
    const now = Date.now();
    const room = db.doc("buildings/" + p.building);
    if (action === "emailAlerts") {
      check(typeof data.active === "boolean");
      tx.update(u, { emailAlerts: data.active });
      return { ok: true };
    }
    if (action === "device") {
      check(typeof token === "string" && token.length < 4096);
      tx.set(db.doc("devices/" + uid), { token });
      return { ok: true };
    }
    if (action === "watch") {
      const until = data.active ? now + 180 * minute : 0;
      tx.update(u, { watchUntil: until });
      tx.set(room.collection("watchers").doc(uid), { until, since: now });
      return { ok: true };
    }
    check(typeof id === "string" && /^[WD][0-9]{2}$/.test(id));
    const ref = room.collection("machines").doc(id);
    const m = (await tx.get(ref)).data();
    check(m, "Machine introuvable.");
    const patch = (fields) => {
      tx.update(ref, fields);
      return { ok: true };
    };
    if (action === "maintenance") {
      check(p.admin && !m.owner);
      return patch({
        status: m.status === "maintenance" ? "free" : "maintenance",
      });
    }
    if (action === "start") {
      check(
        m.status === "free" && !m.owner,
        "Cette machine vient d’être prise.",
        "aborted",
      );
      check(
        Number.isInteger(minutes) && minutes > 0 && minutes <= 240,
        "Durée non valide.",
      );
      const trial = !p.admin && p.paidUntil <= now;
      if (trial) {
        // Preserve the original washer flag on existing accounts.
        check(["washer", "dryer"].includes(m.type));
        const flag = m.type === "dryer" ? "dryerUsed" : "used";
        check(
          !p[flag] && !p.paidUntil && !p.plan,
          "Abonnement requis.",
          "failed-precondition",
        );
        tx.update(u, { [flag]: true });
      }
      const key = randomUUID(),
        end = now + minutes * minute;
      tx.create(room.collection("cycles").doc(key), {
        uid,
        id,
        started: now,
        end,
        trial,
      });
      tx.create(db.doc("reminders/" + key), {
        building: p.building,
        id,
        due: end,
      });
      return patch({
        status: "running",
        alertedAt: null,
        owner: uid,
        name: p.name,
        cycle: key,
        started: now,
        end,
        snoozes: 0,
        reminderAt: null,
      });
    }
    check(m.owner && (p.admin || uid === m.owner));
    check(m.cycle === cycle, "Le cycle a changé.", "aborted");
    const log = room.collection("cycles").doc(cycle),
      alarm = db.doc("reminders/" + cycle);
    if (action === "release") {
      tx.update(log, { released: now, releasedBy: uid });
      tx.delete(alarm);
      return patch({
        status: "free",
        owner: null,
        name: null,
        cycle: null,
        end: null,
        started: null,
        snoozes: 0,
        reminderAt: null,
      });
    }
    if (action === "extend") {
      check(
        m.end > now && m.end + 10 * minute <= m.started + 240 * minute,
        "Cycle terminé ou durée maximale atteinte.",
      );
      const end = m.end + 10 * minute;
      tx.update(log, { end });
      tx.update(alarm, { due: end });
      return patch({ end });
    }
    check(action === "snooze" && m.end <= now);
    const reminderAt = now + (m.snoozes ? 2 : 5) * minute;
    tx.set(alarm, {
      building: p.building,
      id,
      due: reminderAt,
    });
    return patch({ status: "ready", reminderAt, snoozes: m.snoozes + 1 });
  });
}
module.exports = { join, act, check, account, digest };
