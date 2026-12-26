const { deliveryId, report, sendTo } = require("./alerts");
const grace = 10 * 60000;

async function scheduleCycle(event, queue, uri) {
  const before = event.data.before.data(), m = event.data.after.data();
  if (!m.owner || !m.cycle || !m.end || m.status !== "running" ||
      (m.cycle === before.cycle && m.end === before.end)) return;
  const { building, id } = event.params;
  for (const kind of ["ready", "overdue"]) {
    const due = m.end + (kind === "overdue" ? grace : 0);
    try {
      await queue.enqueue({ building, id, cycle: m.cycle, end: m.end, kind }, {
        id: deliveryId(m.cycle + "/" + due, kind), scheduleTime: new Date(due), uri,
      });
    } catch (e) {
      if (e.code !== "functions/task-already-exists") throw e;
    }
  }
}

async function deadline(job, deps) {
  const { db, now = Date.now, log = report } = deps;
  const { building, id, cycle, end, kind } = job;
  const due = end + (kind === "overdue" ? grace : 0);
  const note = (outcome) => log({kind, outcome});
  if (now() < due) throw Error("Early dispatch");
  if (now() - due > 300000) return note("expired");
  const room = db.doc("buildings/" + building);
  const ref = room.collection("machines").doc(id);
  const machine = (await ref.get()).data();
  const matches = m => m?.cycle === cycle && m.end === end && m.owner;
  const label = (id.startsWith("D") ? "Sèche-linge " : "Lave-linge ") + id;
  const key = kind + "/" + cycle + "/" + end;
  if (kind === "ready") {
    // A user may already have tapped Libérer at the beep. A release before
    // the deadline cancels this message, a release at or after it does not.
    const history = (await room.collection("cycles").doc(cycle).get()).data();
    if (history?.id !== id || history.end !== end ||
        (history.released != null && history.released < end)) return note("cancelled");
    return sendTo(history.uid, building, kind, key, label + " · Cycle terminé",
      "Votre cycle est terminé. Si ce n’est pas déjà fait, récupérez votre linge et libérez la machine dans l’application.",
      deps, async () => true);
  }
  if (kind !== "overdue" || !matches(machine)) return note("cancelled");
  const admins = await db.collection("users").where("building", "==", building)
    .where("admin", "==", true).get();
  if (admins.empty) return note("no_admin");
  const name = String(machine.name || "Utilisateur sans pseudo").replace(/[\r\n\u0000-\u001f]/g, " ");
  const results = await Promise.allSettled(admins.docs.map(admin =>
    sendTo(admin.id, building, kind, key, "Intervention requise · " + label,
      "Le cycle de « " + name + " » sur la machine " + id +
      " est terminé depuis au moins 10 minutes. La machine n’a pas été libérée dans l’application. Merci d’intervenir et de vérifier la situation avant de la libérer.",
      deps, async () => Boolean(matches((await ref.get()).data())))));
  const failure = results.find(r => r.status === "rejected");
  if (failure) throw failure.reason;
}

module.exports = { scheduleCycle, deadline };
