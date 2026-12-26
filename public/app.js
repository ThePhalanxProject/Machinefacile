const $ = (id) => document.getElementById(id);
const sdk = (name) =>
  import("https://www.gstatic.com/firebasejs/11.10.0/firebase-" + name + ".js");
let timer,
  profile,
  uid,
  machines = [],
  live = false,
  selected,
  call,
  app;
let billingMode = "off", awaitingPayment = false;
function updateOffer(){
  const test = billingMode === "test" && profile.admin;
  const enabled = test || (billingMode === "live" && !profile.admin);
  const subscribed = test ? profile.testUntil > Date.now() : paid();
  $("plans").hidden = profile.admin && !test;
  $("plans").textContent = test ? "Tester Stripe" : "Abonnement";
  $("portal").hidden = !enabled || !(test ? profile.testCustomer : profile.customer);
  $("month").hidden = $("year").hidden = !enabled || subscribed;
  $("offerTitle").textContent = test ? "Stripe · Mode test" : "Mon abonnement";
  $("terms").textContent = !enabled ? "Les abonnements seront bientôt disponibles. Vos essais gratuits restent accessibles." :
    test ? "Simulation réservée aux administrateurs. Utilisez une carte de test Stripe. Aucun débit réel." :
    "Lavages et séchages inclus. TVA non applicable. Paiement sécurisé par Stripe. Renouvellement automatique jusqu’à résiliation. Les essais inutilisés prennent fin dès l’abonnement.";
  const until = test ? profile.testUntil : profile.paidUntil;
  $("billingStatus").textContent = enabled && subscribed ?
    ((test ? profile.testPlan : profile.plan)==="year"?"Annuel · ":"Mensuel · ")+
    ((test ? profile.testCancel : profile.cancelAtEnd)?"Fin le ":"Accès jusqu’au ")+new Date(until).toLocaleDateString("fr-FR") : "";
  if (awaitingPayment && enabled && subscribed) {
    awaitingPayment=false;
    note(test ? "Paiement test confirmé par Stripe." : "Paiement confirmé. Votre abonnement est actif.");
  }
}
const paid = () => profile.admin || profile.paidUntil > Date.now();
function note(message) {
  clearTimeout(timer);
  const box = $("note");
  (document.querySelector("dialog[open]") || document.body).append(box);
  box.textContent = message;
  box.hidden = false;
  timer = setTimeout(() => (box.hidden = true), 5500);
}
function error(e) {
  if (e.code === "functions/failed-precondition") {
    openPlans();
    return;
  }
  note(
    e.code?.startsWith("functions/") && e.code !== "functions/internal"
      ? e.message
      : e.code?.startsWith("auth/")
        ? "Vérifiez votre e-mail et votre mot de passe, ou réinitialisez-le."
        : "Connexion impossible. Réessayez.",
  );
}
function bind(id, fn, event = "click") {
  $(id).addEventListener(event, async (e) => {
    e.preventDefault();
    const button = e.submitter || $(id);
    button.disabled = true;
    try {
      await fn();
    } catch (err) {
      error(err);
    } finally {
      button.disabled = false;
    }
  });
}
function show(id, text) {
  for (const key of ["loading", "login", "verify", "join"])
    $(key).hidden = key !== id;
  document.querySelector(".logout").hidden = id === "login";
  if (text) $("intro").textContent = text;
}
async function boot() {
  const [core, A, F, C, config] = await Promise.all([
    sdk("app"),
    sdk("auth"),
    sdk("firestore"),
    sdk("functions"),
    fetch("/__/firebase/init.json").then((r) => r.json()),
  ]);
  try {
    const response=await fetch("/billing-mode.json",{cache:"no-store"});
    if(response.ok)billingMode=(await response.json()).mode;
  }catch { /* The free trial works without billing configuration. */ }
  app = core.initializeApp(config);
  const auth = A.getAuth(app),
    db = F.getFirestore(app),
    api = C.getFunctions(app, "europe-west1");
  call = async (name, data) => (await C.httpsCallable(api, name)(data)).data;
  let register = false;
  bind("toggle", () => {
    register = !register;
    $("submitLogin").textContent = register
      ? "Créer mon compte"
      : "Se connecter";
    $("toggle").textContent = register
      ? "J’ai déjà un compte"
      : "Créer un compte";
    $("pass").autocomplete = register ? "new-password" : "current-password";
  });
  bind(
    "login",
    async () => {
      const email = $("email").value.trim(),
        password = $("pass").value;
      if (register) {
        const result = await A.createUserWithEmailAndPassword(
          auth,
          email,
          password,
        );
        await A.sendEmailVerification(result.user);
      } else await A.signInWithEmailAndPassword(auth, email, password);
    },
    "submit",
  );
  bind("reset", async () => {
    if (!$("email").value) return note("Saisissez votre adresse e-mail.");
    await A.sendPasswordResetEmail(auth, $("email").value.trim());
    note("Consultez votre messagerie.");
  });
  bind("verified", () => location.reload());
  bind("resend", async () => {
    await A.sendEmailVerification(auth.currentUser);
    note("Lien envoyé.");
  });
  $("adminJoin").addEventListener("toggle", () => {
    const admin = $("adminJoin").open;
    $("code").disabled = !admin;
    $("code").required = admin;
    if (!admin) $("code").value = "";
  });
  bind(
    "join",
    async () => {
      const data = { name: $("name").value.trim() };
      if (!data.name) return note("Saisissez un prénom ou un pseudo.");
      if ($("adminJoin").open) {
        data.code = $("code").value.trim();
        if (!data.code) return note("Saisissez votre code administrateur.");
      }
      try {
        await call("join", data);
      } catch (e) {
        if (e.code !== "functions/internal") throw e;
        note("Inscription impossible. Contactez l’administrateur (join/internal).");
      }
    },
    "submit",
  );
  document.querySelectorAll(".logout").forEach(
    (button) =>
      (button.onclick = async () => {
        if (localStorage.getItem("pushUid") === uid) {
          try {
            await call("laundry", { action: "device", token: "" });
            localStorage.removeItem("pushUid");
          } catch {}
        }
        await A.signOut(auth);
        location.replace("/");
      }),
  );
  let subscribed = false;
  A.onAuthStateChanged(auth, async (user) => {
    if (!user) {
      if (uid) return location.reload();
      return show("login");
    }
    uid = user.uid;
    if (!user.emailVerified)
      return show(
        "verify",
        "Validez votre adresse dans le message reçu, puis revenez ici.",
      );
    try {
      await user.getIdToken(true);
    } catch (e) {
      return error(e);
    }
    F.onSnapshot(
      F.doc(db, "users", uid),
      (snap) => {
        if (!snap.exists())
          return show(
            "join",
            "Inscription libre, sans code. Tous les inscrits peuvent voir votre pseudo pendant vos cycles.",
          );
        profile = snap.data();
        $("onboarding").classList.add("hidden");
        $("app").classList.add("visible");
        $("member").textContent =
          profile.name +
          " · " +
          profile.building +
          (profile.admin ? " · Admin" : "");
        updateOffer();
        if (!subscribed) {
          subscribed = true;
          F.onSnapshot(
            F.collection(db, "buildings", profile.building, "machines"),
            { includeMetadataChanges: true },
            (list) => {
              const previous = live ? machines : [];
              live = !list.metadata.fromCache;
              machines = list.docs.map((d) => ({ ...d.data(), id: d.id }));
              render();
              if (live && profile.watchUntil > Date.now()) {
                for (const m of machines) {
                  const before = previous.find(item => item.id === m.id);
                  if (m.status === "free" && before?.owner && before.owner !== uid) alertMachine(m, true);
                }
              }
              if (popup.open && popup.dataset.kind === "free" &&
                  !machines.some(m=>m.id===popup.dataset.machine && m.status==="free")) popup.close();
            },
            () => {
              live = false;
              machines = [];
              render();
              note("Accès interrompu.");
            },
          );
          const payment = new URLSearchParams(location.search).get("payment");
          if (payment) {
            awaitingPayment = payment === "success";
            note(
              payment === "success"
                ? "Retour de Stripe. Vérification du paiement…"
                : "Paiement annulé.",
            );
            history.replaceState({}, "", "/");
            updateOffer();
          }
        }
        render();
      },
      () => show("loading", "Accès refusé. Reconnectez-vous."),
    );
  });
}
function openPlans() {
  updateOffer();
  $("offer").showModal();
}
bind("plans", openPlans);
for (const plan of ["month", "year", "portal"])
  bind(plan, async () => {
    const { url } = await call("billing", { plan, mode:billingMode });
    if (url) location.assign(url);
    else note("Paiement en cours de vérification.");
  });
async function change(action, m, extra = {}) {
  if (!live || !navigator.onLine) throw Error("offline");
  return call("laundry", {
    action,
    id: m.id,
    cycle: m.cycle || null,
    ...extra,
  });
}
function button(parent, label, fn, style = "ghost") {
  const b = document.createElement("button");
  b.textContent = label;
  b.className = "btn-mini " + style;
  b.type = "button";
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      error(e);
    } finally {
      b.disabled = false;
    }
  };
  parent.append(b);
}
function credit(type) {
  return !profile.plan && !profile.paidUntil && !(type === "dryer" ? profile.dryerUsed : profile.used);
}
function creditLabel() {
  if (credit("washer") && credit("dryer")) return "1 lavage et 1 séchage offerts";
  if (credit("washer")) return "1 lavage offert restant";
  if (credit("dryer")) return "1 séchage offert restant";
  return "Abonnement requis pour le prochain cycle";
}
function choose(m) {
  if (!paid() && !credit(m.type)) return openPlans();
  selected = m;
  $("title").textContent = "Démarrer " + m.id;
  $("warning").textContent = paid()
    ? "Démarrez aussi la machine sur place."
    : "Ce démarrage utilisera votre " + (m.type==="dryer"?"séchage":"lavage") + " offert.";
  const presets = m.type === "washer" ? [30, 45, 60, 90] : [40, 60, 80, 100];
  $("minutes").value = presets[1];
  $("choices").replaceChildren();
  for (const n of presets)
    button($("choices"), n + " min", () => ($("minutes").value = n));
  $("duration").showModal();
}
bind("cancel", () => $("duration").close());
bind(
  "start",
  async () => {
    $("duration").close();
    await change("start", selected, { minutes: Number($("minutes").value) });
  },
  "submit",
);
function render() {
  for (const section of ["washer", "dryer"]) $(section).replaceChildren();
  const online = live && navigator.onLine;
  $("sync").textContent = online ? "En direct" : "Hors ligne";
  $("sync").classList.toggle("live", online);
  $("access").textContent = profile.admin
    ? "Gestion de la résidence"
    : paid()
      ? (profile.cancelAtEnd ? "Fin le " : "Accès jusqu’au ") +
        new Date(profile.paidUntil).toLocaleDateString("fr-FR")
      : creditLabel();
  const mail = profile.emailAlerts !== false;
  $("mailStatus").textContent = "Alertes par e-mail " + (mail ? "activées" : "désactivées");
  $("mailToggle").textContent = mail ? "Désactiver" : "Activer";
  const watch = profile.watchUntil > Date.now();
  $("watchText").textContent = watch
    ? "Alertes de disponibilité jusqu’à " +
      new Date(profile.watchUntil).toLocaleTimeString("fr-FR", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Me prévenir si une machine se libère pendant 3 h";
  $("watch").textContent = watch ? "Arrêter" : "Activer";
  for (const m of machines) {
    const card = document.createElement("article");
    const mine = m.owner === uid,
      ready = m.status === "ready" || (m.owner && m.end <= Date.now());
    const free = m.status === "free";
    card.className = "card";
    card.id = m.id;
    card.innerHTML =
      '<div class="porthole"><svg viewBox="0 0 100 100"><circle class="ring-bg" cx="50" cy="50" r="42"/><circle class="ring-progress" cx="50" cy="50" r="42" stroke-dasharray="264"/></svg><div class="icon"></div></div><div class="label"></div><div class="status"></div><div class="who"></div><div class="time"></div><div class="actions"></div>';
    const part = (k) => card.querySelector("." + k);
    part("icon").textContent = m.type === "washer" ? "💧" : "☀️";
    part("label").textContent = m.id;
    part("status").classList.add(
      free ? "libre" : ready ? "termine" : "en_cours",
    );
    part("status").textContent = free
      ? "Libre"
      : ready
        ? "À récupérer"
        : m.owner
          ? "En cours"
          : "Maintenance";
    part("who").textContent = mine ? "Vous" : m.name || "";
    const actions = part("actions");
    if (online) {
      if (free) button(actions, "Je l’utilise", () => choose(m), "primary");
      if (profile.admin && !m.owner)
        button(actions, free ? "Maintenance" : "Remettre en service", () =>
          change("maintenance", m),
        );
      if (m.owner && (mine || profile.admin)) {
        if (!ready) button(actions, "+10 min", () => change("extend", m));
        else
          button(
            actions,
            "Rappel " + (m.snoozes ? 2 : 5) + " min",
            async () => {
              await change("snooze", m);
              note("Rappel programmé.");
            },
          );
        button(
          actions,
          "Libérer",
          () => {
            if (confirm("Le linge a été retiré de " + m.id + " ?"))
              return change("release", m);
          },
          "primary",
        );
      }
    }
    $(m.type).append(card);
  }
  updateTimers();
}
let audio, alertTimeout;
const popup = $("machineAlert");
const queue = [];
function unlockAudio() {
  try {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    audio ||= new Context();
    if (audio.state !== "running") audio.resume().catch(() => {});
  } catch { /* Visual alerts remain available. */ }
}
for (const event of ["pointerup", "keydown", "click"]) {
  document.addEventListener(event, unlockAudio, {capture:true});
}
function beep() {
  if (!audio || audio.state !== "running") return false;
  for (const [offset, hz] of [[0, 660], [0.2, 880]]) {
    const tone = audio.createOscillator(), gain = audio.createGain();
    const at = audio.currentTime + offset;
    tone.frequency.value = hz;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.18, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.17);
    tone.connect(gain).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.18);
  }
  return true;
}
bind("testSound", async () => {
  unlockAudio();
  if (audio) await audio.resume();
  if (!beep()) note("Son indisponible sur cet appareil.");
});
function alertMachine(m, free = false) {
  queue.push({id:m.id, cycle:m.cycle, free});
  nextAlert();
}
function nextAlert() {
  if (popup.open || document.hidden) return;
  while (queue.length) {
    const {id, cycle, free} = queue.shift();
    const m = machines.find(item=>item.id===id);
    if (!m || (free ? m.status!=="free" || profile.watchUntil<=Date.now() : m.cycle!==cycle || m.owner!==uid)) continue;
    $("alertMachine").textContent = (m.type==="washer"?"Lave-linge ":"Sèche-linge ")+id;
    $("alertTitle").textContent = free ? "Machine libre !" : "Cycle terminé !";
    $("alertBody").textContent = free ? "La machine est disponible maintenant." : "Votre linge est prêt. Pensez à le récupérer.";
    popup.dataset.machine=id;
    popup.dataset.kind=free?"free":"done";
    popup.showModal();
    alertTimeout=setTimeout(()=>popup.close(),10000);
    beep();
    break;
  }
}
popup.addEventListener("close",()=>{clearTimeout(alertTimeout);nextAlert()});
document.addEventListener("visibilitychange",nextAlert);
const announced = new Set();

function updateTimers() {
  for (const m of machines) {
    if (!m.owner) continue;
    const seconds = Math.max(0, Math.ceil((m.end - Date.now()) / 1000));
    const card = $(m.id);
    const key = m.cycle + "/" + (m.reminderAt || 0);
    if (live && !seconds && m.owner === uid && (!m.reminderAt || Date.now() >= m.reminderAt) && !announced.has(key)) {
      announced.add(key);
      alertMachine(m);
    }
    card.querySelector(".time").textContent =
      Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    const ring = card.querySelector(".ring-progress");
    ring.style.stroke = "var(--busy)";
    ring.style.strokeDashoffset =
      264 *
      Math.min(1, Math.max(0, 1 - (seconds * 1000) / (m.end - m.started)));
  }
}
setInterval(() => {
  if (profile) updateTimers();
}, 1000);
setInterval(() => {
  if (profile) render();
}, 15000);
window.addEventListener("offline", () => {
  live = false;
  if (profile) render();
});
window.addEventListener("online", () => location.reload());
async function enablePush() {
  if (
    !("Notification" in window) ||
    (await Notification.requestPermission()) !== "granted"
  )
    throw {
      code: "functions/unavailable",
      message:
        "Autorisez les notifications dans votre navigateur. Sur iPhone, ouvrez l’application depuis l’écran d’accueil.",
    };
  const M = await sdk("messaging");
  const vapidKey = await fetch("/vapid.txt").then((r) =>
    r.ok ? r.text() : "",
  );
  const options = {
    serviceWorkerRegistration: await navigator.serviceWorker.ready,
  };
  if (vapidKey.trim()) options.vapidKey = vapidKey.trim();
  const token = await M.getToken(M.getMessaging(app), options);
  await call("laundry", { action: "device", token });
  localStorage.setItem("pushUid", uid);
  note("Rappels activés sur cet appareil.");
}
bind("mailToggle", async () => {
  const active = profile.emailAlerts === false;
  await call("laundry", { action: "emailAlerts", active });
  note(active ? "Alertes par e-mail activées." : "Alertes par e-mail désactivées.");
});
bind("push", enablePush);
bind("watch", async () => {
  const active = profile.watchUntil <= Date.now();
  let foregroundOnly = false;
  if (active) {
    try { await enablePush(); } catch { foregroundOnly = true; }
  }
  await call("laundry", { action: "watch", active });
  if (foregroundOnly) note(profile.emailAlerts === false
    ? "Alertes activées dans l’application ouverte uniquement."
    : "Alertes activées dans l’application et par e-mail.");
});
if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("/sw.js")
    .catch(() => note("Notifications indisponibles."));
boot().catch(() => {
  $("loading").textContent =
    "Firebase indisponible. Vérifiez la connexion et la configuration Hosting.";
});
