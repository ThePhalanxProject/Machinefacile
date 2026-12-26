const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
async function setup() {
  const [, , address, project] = process.argv;
  const key = fs.readFileSync(0, "utf8").trim();
  const response = await fetch("https://api.brevo.com/v3/senders", {
    headers: { "api-key": key }, signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error("Check Brevo API access. HTTP " + response.status);
  const { senders } = await response.json();
  const from = senders.find(s => s.active && s.email.toLowerCase() === address.trim().toLowerCase());
  if (!from) throw Error("Verify this sender address in Brevo first.");
  const result = spawnSync("firebase", ["functions:secrets:set", "MF_MAIL",
    "--project", project, "--data-file", "-", "--non-interactive"], {
    stdio: ["pipe", "inherit", "inherit"],
    input: JSON.stringify({ sender: from.email, key }),
  });
  if (result.status !== 0) throw Error("Firebase secret storage failed.");
}
setup().catch(e => {
  console.error(/^(Check Brevo|Verify this|Firebase secret)/.test(e.message) ? e.message : "Email setup failed. Check connectivity and key format.");
  process.exitCode = 1;
});
