const test = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { deliver, sendBrevo, eventKind } = require("../alerts");
const { act } = require("../laundry");

test("snooze scheduling does not immediately send a reminder", () => {
  const running = { owner: "u", cycle: "c", status: "running" };
  const ready = { ...running, status: "ready", alertedAt: 1 };
  assert.equal(eventKind(running, ready), "ready");
  const pending = { ...ready, snoozes: 1, reminderAt: 10 };
  assert.equal(eventKind(ready, pending), undefined);
  assert.equal(eventKind(pending, { ...pending, alertedAt: 10 }), "reminder");
  assert.equal(eventKind({status:"maintenance"}, {status:"free"}), undefined);
});

test("Brevo receives a private message and tolerates duplicate retries", async () => {
  for (const status of [201, 400, 503]) {
    const send = sendBrevo({to:[{ email:"a@example.com" }]}, {key:"fake",sender:"b@example.com"},
      async (url, opts) => {
        assert.equal(url, "https://api.brevo.com/v3/smtp/email");
        const message = JSON.parse(opts.body);
        assert.equal(message.sender.email,"b@example.com");
        assert.deepEqual(message.to,[{email:"a@example.com"}]);
        return new Response(JSON.stringify({code:status===400?"duplicate_parameter":"unknown"}),{status});
      });
    if (status===503) await assert.rejects(send,/delivery failed/);
    else await send;
  }
});

test("owner, opt-out, stale events and private same-building availability", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST
}, async () => {
  const db = getFirestore(initializeApp({projectId:"demo-mf"}));
  const building = "mailroom", id = "D01";
  const room = db.doc("buildings/"+building);
  const machine = room.collection("machines").doc(id);
  const messages = [];
  const history = [];
  const deps = {db, log: item => history.push(item), auth: {getUser: async uid => ({
    email:uid+"@example.com", emailVerified:uid!=="unverified",disabled:uid==="blocked"
  })},send: async m => messages.push(m)};
  for (const uid of ["owner","watcher","blocked","other","off","expired","unverified","late"]) {
    const until = Date.now() + (uid==="expired"?-1:60000);
    await db.doc("users/"+uid).set({ building:uid==="other"?"elsewhere":building,watchUntil:until });
    await room.collection("watchers").doc(uid).set({until,since:uid==="late"?until:0});
  }
  await act("off",{action:"emailAlerts",active:false});
  await assert.rejects(act("owner",{action:"emailAlerts",active:"false"}));
  await machine.set({owner:"owner",type:"dryer",cycle:"cycle",status:"running"});
  const change = async patch => {
    const before = await machine.get();
    await machine.update(patch);
    return {id:"event"+patch.status,params:{building,id},data:{before,after:await machine.get()}};
  };
  const ready = await change({status:"ready",alertedAt:Date.now()});
  await machine.update({ unrelated: true });
  await deliver(ready,deps);
  assert.equal(messages.length,1);
  assert.match(messages[0].subject,/Sèche-linge D01/);
  assert.equal(messages[0].headers.idempotencyKey, require("../alerts").deliveryId(ready.id, "owner"));
  assert.deepEqual(messages[0].to,[{email:"owner@example.com"}]);
  const free = await change({status:"free",owner:null});
  await deliver(ready,deps);
  await deliver(free,deps);
  await deliver(free,{...deps,now:()=>Date.now()+310000});
  assert.ok(history.some(item => item.outcome === "superseded"));
  assert.ok(history.some(item => item.outcome === "accepted"));
  assert.ok(history.some(item => item.outcome === "disabled"));
  assert.equal(JSON.stringify(history).includes("@"), false);
  assert.equal(messages.length,2);
  assert.deepEqual(messages[1].to,[{email:"watcher@example.com"}]);
  assert.match(messages[1].subject,/disponible/);
  await deliver(free,deps);
  assert.equal(messages[1].headers.idempotencyKey,messages[2].headers.idempotencyKey);
});

test("delivery failures report a safe diagnostic without provider text", async () => {
  await assert.rejects(sendBrevo({}, {}, async () => new Response(
    JSON.stringify({code:"unauthorized",message:"unrecognised IP address, private@example.com"}),
    {status:401})), e => e.code === 401 && e.providerReason === "ip_restriction" &&
    !JSON.stringify(e).includes("private@example.com"));
});

test("Brevo receives a valid stable UUID specific to one event and one user", async () => {
  const { deliveryId } = require("../alerts");
  const key = deliveryId("event-1", "a");
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(key, deliveryId("event-1", "a"));
  assert.notEqual(key, deliveryId("event-1", "b"));
  assert.notEqual(key, deliveryId("event-2", "a"));
  await assert.rejects(sendBrevo({}, {}, async () => new Response(
    JSON.stringify({code:"invalid_parameter",message:"IdempotencyKey must be a UUID"}),
    {status:400})), e => e.code === 400 && e.providerReason === "idempotency_key");
});
