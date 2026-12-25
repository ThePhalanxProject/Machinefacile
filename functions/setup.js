// Operator only. Run locally with Application Default Credentials.
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { randomBytes } = require("node:crypto");
const { digest } = require("./laundry");
async function run() {
  const [projectId, building, role, count = "1"] = process.argv.slice(2);
  if (
    !projectId ||
    !building ||
    !/^[a-zA-Z0-9_-]+$/.test(building) ||
    !["admin", "resident"].includes(role) ||
    !/^([1-9]|[1-9][0-9])$/.test(count)
  )
    throw Error("node setup.js PROJECT BUILDING admin|resident [1-99]");
  initializeApp({ projectId });
  const db = getFirestore(),
    room = db.doc("buildings/" + building);
  await db.runTransaction(async (tx) => {
    if ((await tx.get(room)).exists) return;
    tx.create(room, { created: Date.now() });
    for (const prefix of ["W", "D"])
      for (let i = 1; i <= 5; i++) {
        tx.create(room.collection("machines").doc(prefix + "0" + i), {
          type: prefix === "W" ? "washer" : "dryer",
          status: "free",
          owner: null,
        });
      }
  });
  const batch = db.batch(),
    codes = [];
  for (let i = 0; i < Number(count); i++) {
    const code = randomBytes(15).toString("base64url");
    codes.push(code);
    batch.create(db.doc("invitations/" + digest(code)), {
      building,
      admin: role === "admin",
    });
  }
  await batch.commit();
  console.log(codes.join("\n"));
}
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
