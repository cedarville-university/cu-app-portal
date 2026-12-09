import { createRemoteJWKSet, customFetch, jwtVerify, type JWTVerifyGetKey } from "jose";
import { directoryUuid, type AppDirectoryConfig } from "./config";
import { directoryDenied } from "./errors";
const keySets = new Map<string, JWTVerifyGetKey>();
function keySet(config: AppDirectoryConfig) {
  let keys = keySets.get(config.tenantId);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${config.tenantId}/discovery/v2.0/keys`), {
      timeoutDuration: 5000,
      [customFetch]: (input, options) => fetch(input, { ...options, redirect: "error" }),
    });
    keySets.set(config.tenantId, keys);
  }
  return keys;
}
export async function validateAppDirectoryToken(authorization: string | null, config: AppDirectoryConfig, deps: { jwks?: JWTVerifyGetKey | CryptoKey } = {}): Promise<{objectId:string;clientId:string}> {
  try {
    const match = authorization?.match(/^Bearer ([^\s]{1,16384})$/i);
    if (!match) throw directoryDenied();
    const { payload } = await jwtVerify(match[1], deps.jwks ?? keySet(config), {
      algorithms: ["RS256"], issuer: config.issuer, audience: config.audience, requiredClaims: ["exp", "nbf", "sub"],
    });
    if (payload.tid !== config.tenantId || payload.aud !== config.audience || payload.ver !== "2.0" ||
      typeof payload.oid !== "string" || !directoryUuid.test(payload.oid) ||
      typeof payload.azp !== "string" || !directoryUuid.test(payload.azp) ||
      Object.hasOwn(payload, "scp") || Object.hasOwn(payload, "act") || Object.hasOwn(payload, "may_act") ||
      !(payload.idtyp === "app" || (payload.idtyp === undefined && payload.sub === payload.oid))) throw directoryDenied();
    return { objectId: payload.oid.toLowerCase(), clientId: payload.azp.toLowerCase() };
  } catch { throw directoryDenied(); }
}
