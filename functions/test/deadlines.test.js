const test = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { scheduleCycle, deadline } = require("../deadlines");
const { act } = require("../laundry");

test("start and extension schedule independent end and admin checks", async () => {
  const calls = [];
  const queue = { enqueue: async (job, opts) => calls.push({job,opts}) };
  const running = {cycle:"A", status:"running", owner:"owner", end:100000};
  const event = (a,b) => ({params:{id:"W01", building:"home"},
    data:{before:{data:()=>a},after:{data:()=>b}}});
  await scheduleCycle(event({},running),queue,"https://worker.run.app");
  await scheduleCycle(event(running,running),queue);
  await scheduleCycle(event(running,{...running,end:700000}),queue);
  assert.deepEqual(calls.map(c=>c.opts.scheduleTime.getTime()),[100000,700000,700000,1300000]);
  assert.deepEqual(calls.map(c=>c.job.kind),["ready","overdue","ready","overdue"]);
  assert.equal(new Set(calls.map(c=>c.opts.id)).size,4);
  const duplicate = {enqueue:async()=>{throw Object.assign(Error(),{code:"functions/task-already-exists"})}};
  await scheduleCycle(event({},running),duplicate);
  await assert.rejects(scheduleCycle(event({},running),{enqueue:async()=>{throw Error("denied")}}));
});

test("completion survives immediate release, extension invalidates jobs, snooze never delays escalation", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST
}, async () => {
  const db = getFirestore(initializeApp({projectId:"demo-mf"}));
  const building = "deadlines", id = "W01";
  const room = db.doc("buildings/"+building);
  const ref = room.collection("machines").doc(id);
  await ref.set({type:"washer",status:"free"});
  for(const uid of ["resident","neighbor","localAdmin","otherAdmin"]) {
    await db.doc("users/"+uid).set({building:uid==="otherAdmin"?"elsewhere":building,
      admin:uid.endsWith("Admin"),name:"Camille",paidUntil:Date.now()+86400000,
      emailAlerts:uid!=="localAdmin"});
  }
  const sent = [];
  let time;
  const deps = {db,now:()=>time,log:()=>{},send:async m=>sent.push(m),
    auth:{getUser:async uid=>({emailVerified:true,email:uid+"@example.com"})}};
  const run = async (m,kind) => {
    time=m.end+(kind==="overdue"?600000:0);
    await deadline({building,id,cycle:m.cycle,end:m.end,kind},deps);
  };
  const start = async () => {
    await act("resident",{action:"start",minutes:1,id});
    return (await ref.get()).data();
  };
  const original=await start();
  await act("resident",{action:"extend",cycle:original.cycle,id});
  for(const k of ["ready","overdue"]) await run(original,k);
  assert.equal(sent.length,0);
  const extended=(await ref.get()).data();
  await run(extended,"ready");
  assert.deepEqual(sent[0].to,[{email:"resident@example.com"}]);
  await ref.update({status:"ready",snoozes:3,reminderAt:extended.end+660000});
  time=extended.end+599999;
  await assert.rejects(deadline({building,id,cycle:extended.cycle,end:extended.end,kind:"overdue"},deps));
  await run(extended,"overdue");
  assert.equal(sent.length,2);
  assert.deepEqual(sent[1].to,[{email:"localAdmin@example.com"}]);
  assert.match(sent[1].textContent,/Camille/);
  assert.match(sent[1].textContent,/W01/);
  assert.match(sent[1].textContent,/intervenir/);
  await act("resident",{action:"release",cycle:extended.cycle,id});
  await run(extended,"ready"); // release before simulated end
  assert.equal(sent.length,2);
  const quick=await start();
  await act("resident",{action:"release",id,cycle:quick.cycle});
  await room.collection("cycles").doc(quick.cycle).update({released:quick.end+1});
  await start();
  await run(quick,"ready");
  await run(quick,"overdue");
  assert.equal(sent.length,3);
  assert.deepEqual(sent[2].to,[{email:"resident@example.com"}]);
});
