// Independent from the web FCM registration in devices/{uid}.
const { check, digest } = require("./laundry");
const minute = 60000;

async function register(db, uid, data, now = Date.now()) {
  const { installation, token, session, action } = data || {};
  check(typeof installation === "string" && /^[a-f0-9-]{36}$/.test(installation));
  const device = db.doc("androidDevices/" + digest(installation));
  return db.runTransaction(async tx => {
    const user = (await tx.get(db.doc("users/" + uid))).data();
    check(user, "Inscription requise.");
    const prev = (await tx.get(device)).data();
    if (action === "remove") {
      if (prev?.uid === uid && prev.session === session) tx.delete(device);
      return;
    }
    if (action === "test") {
      check(prev?.uid === uid && prev.session === session);
      check(!prev.lastTest || now - prev.lastTest >= 30000,
        "Patientez 30 secondes avant un autre test.", "resource-exhausted");
      tx.update(device, {lastTest: now});
      return prev;
    }
    check(action === "register" && typeof token === "string" &&
      /^[A-Za-z0-9_:-]{30,4096}$/.test(token) &&
      typeof session === "string" && /^[a-f0-9-]{36}$/.test(session));
    const previous = await tx.get(db.collection("androidDevices").where("uid","==",uid));
    check(previous.size < 10 || prev?.uid === uid, "Limite d’appareils atteinte.");
    tx.set(device,{uid, token, session, updated:now, lastTest:prev?.lastTest || 0});
  });
}

function message(device, kind, id, key, time = Date.now()) {
  const label = id ? (id.startsWith("W") ? "Lave-linge " : "Sèche-linge ") + id : "Machinefacile";
  const body = {
    ready:"Votre linge est prêt. Pensez à libérer la machine.",
    reminder:"Rappel : votre linge est prêt à récupérer.",
    free:"La machine vient de se libérer.",
    test:"Les notifications Android fonctionnent sur cet appareil.",
  }[kind];
  return {token:device.token, data:{
    title:label, body, kind, session:device.session, tag:digest(key),
    expires:String(time + 5*minute),
  }, android:{priority:"high",ttl:5*minute}};
}

async function notifyAndroid(event, db, messaging, now = Date.now()) {
  const a = event.data.before.data(), b = event.data.after.data();
  const kind = require("./alerts").eventKind(a,b);
  if (!kind) return;
  const {building,id} = event.params;
  const ts = event.data.after.updateTime;
  const at = ts.toMillis();
  if (now-at > 5*minute) return;
  const room = db.doc("buildings/"+building);
  const current = await room.collection("machines").doc(id).get();
  if (kind === "free" ? !current.updateTime?.isEqual(ts) :
    current.data()?.cycle !== b.cycle || current.data()?.alertedAt !== b.alertedAt ||
    current.data()?.reminderAt !== b.reminderAt) return;
  const users = kind !== "free" ? [b.owner] :
    (await room.collection("watchers").where("until",">",now).get()).docs
      .filter(w=>w.id!==a.owner && (w.data().since||0)<=at).map(w=>w.id);
  for (const uid of users) {
    const profile = (await db.doc("users/"+uid).get()).data();
    if (profile?.building!==building || (kind==="free" && !(profile.watchUntil>now))) continue;
    const devices = await db.collection("androidDevices").where("uid","==",uid).get();
    await Promise.all(devices.docs.map(async doc=>{
      try {
        await messaging.send(message(doc.data(),kind,id,event.id,at));
        console.log("Android push accepted",kind);
      } catch (e) {
        if (["messaging/registration-token-not-registered","messaging/invalid-registration-token"].includes(e.code)) {
          await doc.ref.delete({lastUpdateTime:doc.updateTime}).catch(()=>{});
        } else {
          console.error("Android push failure",e.code);
          throw Error("Retry Android push");
        }
      }
    }));
  }
}
module.exports = { register, message, notifyAndroid };
