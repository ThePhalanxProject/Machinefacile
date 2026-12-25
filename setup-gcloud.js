// Operator-only alternative to functions/setup.js for Cloud Shell. Node 22+.
const {execFileSync} = require("node:child_process");
const {createHash, randomBytes} = require("node:crypto");

async function main() {
  const [project, building, role, count = "1"] = process.argv.slice(2);
  if (!project || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
      !building || !/^[a-zA-Z0-9_-]+$/.test(building) ||
      !["admin","resident"].includes(role) || !/^[1-9][0-9]?$/.test(count)) {
    throw Error("Usage: node setup-gcloud.js PROJECT BUILDING admin|resident [1-99]");
  }

  const account = execFileSync("gcloud", ["auth", "print-access-token"], {
    encoding: "utf8", stdio: ["ignore","pipe","inherit"]
  }).trim();
  if (!account) throw Error("No active gcloud access token.");
  const root = "projects/" + project + "/databases/(default)/documents";
  const room = root + "/buildings/" + building;
  async function request(resource, body) {
    const response = await fetch("https://firestore.googleapis.com/v1/" + resource, {
      method: body ? "POST" : "GET",
      headers: {Authorization: "Bearer " + account, "Content-Type": "application/json",
                "x-goog-user-project": project},
      redirect: "error", signal: AbortSignal.timeout(30000),
      body: body && JSON.stringify(body)
    });
    if (response.ok) return true;
    const failure = (await response.json().catch(() => ({}))).error;
    if (!body && response.status === 404 && failure?.status === "NOT_FOUND") return false;
    throw Error("Firestore HTTP " + response.status + ": " +
      (failure?.message || response.statusText));
  }

  const writes = [], codes = [];
  function create(name, fields) {
    writes.push({update: {name, fields}, currentDocument: {exists: false}});
  }
  // Existing buildings keep their inventory and all cycle state.
  if (!await request(room)) {
    create(room, {created: {integerValue: String(Date.now())}});
    for (const prefix of ["W","D"]) {
      for (let n = 1; n <= 5; n++) {
        create(room + "/machines/" + prefix + "0" + n, {
          type: {stringValue: prefix === "W" ? "washer" : "dryer"},
          status: {stringValue: "free"}, owner: {nullValue: null}
        });
      }
    }
  }
  for (let n = 0; n < Number(count); n++) {
    const code = randomBytes(15).toString("base64url");
    codes.push(code);
    const hash = createHash("sha256").update(code).digest("hex");
    create(root + "/invitations/" + hash, {
      building: {stringValue: building}, admin: {booleanValue: role === "admin"}
    });
  }
  await request(root + ":commit", {writes});
  console.log(codes.join("\n"));
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
