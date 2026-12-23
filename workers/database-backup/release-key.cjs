// Runs only in the dedicated recovery job. No storage or database credentials.
const { ManagedIdentityCredential } = require("@azure/identity");
const {
  createHash,
  createPublicKey,
  publicEncrypt,
  constants,
} = require("node:crypto");
const { execFileSync } = require("node:child_process");

function wrapIdentity(publicKey, recipient, secret) {
  const key = createPublicKey({
    key: Buffer.from(publicKey, "base64"),
    format: "der",
    type: "spki",
  });
  if (
    key.asymmetricKeyType !== "rsa" ||
    key.asymmetricKeyDetails.modulusLength !== 3072 ||
    key.asymmetricKeyDetails.publicExponent !== 65537n
  )
    throw Error();
  const identity = Buffer.from(secret);
  try {
    const actual = execFileSync("age-keygen", ["-y"], {
      input: identity,
      encoding: "utf8",
      env: { PATH: process.env.PATH },
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    if (actual !== recipient) throw Error();
    return publicEncrypt(
      { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      identity,
    ).toString("base64");
  } finally {
    identity.fill(0);
  }
}
async function main() {
  const credential = new ManagedIdentityCredential({
    clientId: process.env.RELEASE_CLIENT_ID,
  });
  const token = await credential.getToken(
    "api://" + process.env.DIRECTORY_AUDIENCE + "/.default",
  );
  async function portal(payload) {
    const res = await fetch(
      "https://launch.cedarville.edu/api/internal/backup-key",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: "Bearer " + token.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) throw Error();
    return res.status === 204 ? null : res.json();
  }
  for (let i = 0; i < 5; i++) {
    const claim = await portal({ action: "claim" });
    if (!claim) break;
    const { id, recipient, publicKey } = claim;
    let wrapped = null;
    try {
      if (!/^age1[a-z0-9]{58}$/.test(recipient)) throw Error();
      const name =
        "key-" + createHash("sha256").update(recipient).digest("hex");
      const access = await credential.getToken(
        "https://vault.azure.net/.default",
      );
      const response = await fetch(
        "https://" +
          process.env.RELEASE_VAULT +
          ".vault.azure.net/secrets/" +
          name +
          "?api-version=7.4",
        {
          redirect: "error",
          signal: AbortSignal.timeout(15000),
          headers: { Authorization: "Bearer " + access.token },
        },
      );
      if (!response.ok) throw Error();
      wrapped = wrapIdentity(
        publicKey,
        recipient,
        (await response.json()).value,
      );
    } catch {
      console.error("Backup key retrieval failed");
    }
    await portal({ action: "complete", id, wrapped });
  }
  console.log("Backup key job completed");
}
module.exports = { wrapIdentity };
if (require.main === module)
  main().catch(() => {
    console.error("Backup key job failed");
    process.exitCode = 1;
  });
