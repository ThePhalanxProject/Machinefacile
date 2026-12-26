const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {initializeApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {register,message,notifyAndroid}=require("../android");

test("Android data payload is short-lived, high-priority and scoped to the phone",()=>{
 const m=message({token:"t",session:"s"},"free","D03","event",1000);
 assert.equal(m.data.session,"s");
 assert.equal(m.data.expires,"301000");
 assert.match(m.data.title,/Sèche-linge D03/);
 assert.equal(m.android.priority,"high");
 assert.equal(m.android.ttl,300000);
 assert.ok(Object.values(m.data).every(x=>typeof x==="string"));
});

test("Android devices, private test pushes, rotation, logout, watchers and browser isolation",
 {skip:!process.env.FIRESTORE_EMULATOR_HOST},async()=>{
 const db=getFirestore(initializeApp({projectId:"demo-mf"}));
 const building="android-room",id="W01";
 const room=db.doc("buildings/"+building);
 const ref=room.collection("machines").doc(id);
 const users=["droid-owner","droid-watch","droid-expired"];
 for(const uid of users){
   const until=Date.now()+(uid===users[2]?-1000:60000);
   await db.doc("users/"+uid).set({building,watchUntil:until});
   await room.collection("watchers").doc(uid).set({until,since:0});
 }
 const web=db.doc("devices/"+users[0]); await web.set({token:"unchanged"});
 const device=()=>({action:"register",installation:randomUUID(),session:randomUUID(),token:randomUUID()});
 const a=device(),b=device(),w=device(),x=device();
 await register(db,users[0],a); await register(db,users[0],b);
 await register(db,users[1],w); await register(db,users[2],x);
 await assert.rejects(register(db,users[1],{...a,action:"test"}));
 assert.equal((await register(db,users[0],{...a,action:"test"})).token,a.token);
 await assert.rejects(register(db,users[0],{...a,action:"test"}));
 a.token=randomUUID(); await register(db,users[0],a);
 const cycle=randomUUID();
 await ref.set({status:"running",cycle,owner:users[0]});
 const sent=[];
 const send=async m=>sent.push(m);
 async function change(patch){
  const before=await ref.get();await ref.update(patch);
  const event={id:randomUUID(),params:{building,id},data:{before,after:await ref.get()}};
  await notifyAndroid(event,db,{send}); return event;
 }
 const ready=await change({status:"ready",alertedAt:100});
 assert.deepEqual(new Set(sent.map(m=>m.token)),new Set([a.token,b.token]));
 await register(db,users[0],{...b,action:"remove"});
 await change({snoozes:1,reminderAt:200});
 await change({alertedAt:200});
 assert.equal(sent.length,3); assert.equal(sent[2].token,a.token);
 assert.equal(sent[2].data.kind,"reminder");
 await change({status:"free",cycle:null,owner:null});
 assert.equal(sent.length,4);assert.equal(sent[3].token,w.token);
 await notifyAndroid(ready,db,{send});
 assert.equal(sent.length,4);
 assert.equal((await web.get()).data().token,"unchanged");
});
