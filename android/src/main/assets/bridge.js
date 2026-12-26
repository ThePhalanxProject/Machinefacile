(() => {
  if (location.origin !== "https://machinefacile-d94c9.web.app" || window !== top) return;
  window.addEventListener("message", function connect(event) {
    if (event.data !== "mf-native" || !event.ports[0] || event.source) return;
    window.removeEventListener("message", connect);
    const port = event.ports[0];
    const $ = id => document.getElementById(id);
    const app = $("app");
    if (!app || !$("push")) return;
    // Android owns this control. The original browser listener stays on the detached button.
    const button = $("push").cloneNode(false);
    $("push").replaceWith(button);
    const row = document.createElement("div");
    row.className = "watch-bar";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    row.append(status, button);
    $("watch").parentElement.before(row);
    let registration, send, leaving = false, started = false;
    const show = (msg,label="Activer") => {
      status.textContent = msg;
      button.textContent = label;
      button.disabled = false;
    };
    show("Notifications Android sur ce téléphone");
    const enable = () => {
      if (!started) { init(); return; }
      port.postMessage("enable");
      show("Autorisez les notifications Android.", "Réessayer");
    };
    button.onclick = async () => {
      if (!registration) return enable();
      try {
        button.disabled = true;
        await send({...registration,action:"test"});
        show("Test envoyé. Vérifiez vos notifications.", "Tester à nouveau");
      } catch (e) {
        show(e.code === "functions/resource-exhausted" ? "Réessayez dans 30 secondes." : "Échec de l’envoi du test.", "Réessayer");
      }
    };
    port.onmessage = async ({data}) => {
      if (!started || leaving) return;
      if (data === "blocked" || data === "error") {
        registration = null;
        return show(data === "blocked" ? "Notifications bloquées. Vérifiez les réglages Android." : "Vérifiez votre connexion et les services Google Play.");
      }
      const device = JSON.parse(data);
      try {
        await send({...device,action:"register"});
        if (leaving) return;
        registration = device;
        show("Notifications Android activées", "Tester la notification");
      } catch {
        registration = null;
        show("Enregistrement impossible. Vérifiez votre connexion.", "Réessayer");
      }
    };
    document.addEventListener("click", e => {
      if (e.target.closest(".logout")) {
        leaving=true;
        port.postMessage("disable");
        if (registration) send({...registration,action:"remove"}).catch(()=>{});
      }
      if (e.target.closest("#watch") && $("watch").textContent === "Activer" && !registration) enable();
    }, true);
    // Route the three-hour watch through the existing authenticated callable.
    const watch = $("watch").cloneNode(true);
    $("watch").replaceWith(watch);
    watch.onclick = async () => {
      watch.disabled = true;
      try {
        await laundry({action:"watch",active:watch.textContent === "Activer"});
      } catch { status.textContent = "Disponibilité : échec de la mise à jour."; }
      finally { watch.disabled=false; }
    };
    let laundry;
    async function init() {
      if (started || !app.classList.contains("visible")) return;
      started=true;
      try {
        const version = Array.from(performance.getEntriesByType("resource"))
          .map(x=>x.name).find(x=>/^https:\/\/www\.gstatic\.com\/firebasejs\/[0-9.]+\/firebase-app\.js$/.test(x));
        const base = version || "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
        const sdk = await import(base);
        const fn = await import(base.replace("firebase-app.js","firebase-functions.js"));
        const api=fn.getFunctions(sdk.getApp(),"europe-west1");
        send=fn.httpsCallable(api,"androidPush");
        laundry=fn.httpsCallable(api,"laundry");
        const result=await send({action:"config"});
        port.postMessage(JSON.stringify(result.data));
      } catch { started=false; show("Notifications indisponibles. Vérifiez le déploiement Android.", "Réessayer"); }
    }
    new MutationObserver(init).observe(app,{attributes:true,attributeFilter:["class"]});
    init();
  });
})();
