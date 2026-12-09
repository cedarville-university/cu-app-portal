// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT, type JWTPayload, type CryptoKey } from "jose";
import { validateAppDirectoryToken } from "./auth";
const tenantId = "11111111-1111-4111-8111-111111111111";
const audience = "22222222-2222-4222-8222-222222222222";
const oid = "33333333-3333-4333-8333-333333333333";
const azp = "44444444-4444-4444-8444-444444444444";
const config = { tenantId, audience, issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`, subscriptionId: oid, resourceGroup: "rg", portalOrigin: "https://launch.example.edu" };
let privateKey: CryptoKey; let publicKey: CryptoKey;
beforeAll(async () => { ({privateKey, publicKey} = await generateKeyPair("RS256")); });
async function token(overrides: JWTPayload = {}, algorithm = "RS256") {
  return new SignJWT({ tid: tenantId, oid, azp, idtyp: "app", ver: "2.0", sub: oid, iss: config.issuer, aud: audience,
    exp: Math.floor(Date.now()/1000) + 600, nbf: Math.floor(Date.now()/1000)-1, ...overrides }).setProtectedHeader({alg: algorithm}).sign(privateKey);
}
describe("signed managed workload authentication", () => {
  it("accepts a signed dedicated-audience v2 app token", async () => {
    expect(await validateAppDirectoryToken(`Bearer ${await token()}`, config, { jwks: publicKey })).toEqual({ objectId: oid, clientId: azp });
  });
  it("accepts MI subject evidence when optional idtyp is absent", async () => {
    expect(await validateAppDirectoryToken(`Bearer ${await token({ idtyp: undefined })}`, config, { jwks: publicKey })).toMatchObject({objectId: oid});
  });
  it.each([
    {aud: "00000003-0000-0000-c000-000000000000"}, {aud:[audience,"other"]}, {tid: azp}, {iss:`https://sts.windows.net/${tenantId}/`},
    {scp:"User.Read"}, {scp:""}, {idtyp:"user"}, {idtyp:undefined,sub:azp}, {oid:"user"}, {azp:undefined}, {ver:"1.0"},
    {exp:1}, {exp:undefined}, {nbf:Math.floor(Date.now()/1000)+600}, {act:{sub:azp}},
  ])("rejects invalid or delegated claims %j", async claims => {
    await expect(validateAppDirectoryToken(`Bearer ${await token(claims)}`, config, { jwks: publicKey })).rejects.toMatchObject({code:"DIRECTORY_NOT_AUTHORIZED",status:401});
  });
  it("rejects a token signed by another key and cookie-only requests", async () => {
    const other = await generateKeyPair("RS256");
    await expect(validateAppDirectoryToken(`Bearer ${await token()}`, config, {jwks: other.publicKey})).rejects.toMatchObject({status:401});
    await expect(validateAppDirectoryToken(null, config, {jwks: publicKey})).rejects.toMatchObject({status:401});
  });
});
