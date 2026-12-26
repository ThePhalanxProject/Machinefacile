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
  const deps = {db, auth: {getUser: async uid => ({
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
  await deliver(ready,deps);
  assert.equal(messages.length,1);
  assert.match(messages[0].subject,/Sèche-linge D01/);
  assert.deepEqual(messages[0].to,[{email:"owner@example.com"}]);
  const free = await change({status:"free",owner:null});
  await deliver(ready,deps);
  await deliver(free,deps);
  await deliver(free,{...deps,now:()=>Date.now()+310000});
  assert.equal(messages.length,2);
  assert.deepEqual(messages[1].to,[{email:"watcher@example.com"}]);
  assert.match(messages[1].subject,/disponible/);
  await deliver(free,deps);
  assert.equal(messages[1].headers.idempotencyKey,messages[2].headers.idempotencyKey);
});
