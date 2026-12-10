import { DefaultAzureCredential } from "@azure/identity";
import type { JWTVerifyGetKey } from "jose";
import { prisma } from "@/lib/db";
import { getPortalDirectory } from "@/features/directory/runtime";
import { validateAppDirectoryToken } from "./auth";
import { loadAppDirectoryConfig, type AppDirectoryConfig } from "./config";
import { DirectoryLookupError, directoryUnavailable } from "./errors";
import { createDirectoryLookupLedger } from "./ledger";
import { createAppDirectoryService, type DirectoryServiceDependencies, type RuntimeIdentity } from "./service";
import { withDirectoryDeadline } from "./deadline";

type RuntimeDependencies = {
  env?: Record<string,string|undefined>; jwks?: JWTVerifyGetKey | CryptoKey;
  credential?: Pick<DefaultAzureCredential,"getToken">;
  fetchImpl?: typeof fetch;
  loadApp?: DirectoryServiceDependencies["loadApp"];
  directory?: DirectoryServiceDependencies["directory"];
  ledger?: DirectoryServiceDependencies["ledger"];
};
/** Deliberately a read-only reader; publishing's ensure-identity method mutates ARM. */
export function createRuntimeIdentityReader(config: AppDirectoryConfig, dependencies: { tokenProvider(signal:AbortSignal):Promise<string>; fetchImpl?:typeof fetch }) {
  const fetchImpl=dependencies.fetchImpl??fetch;
  return async (target:{resourceGroup:string;name:string}, signal:AbortSignal):Promise<RuntimeIdentity> => {
    try {
      if (!/^[\w().-]{1,90}$/.test(target.resourceGroup) || target.resourceGroup.endsWith(".") || !/^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$/i.test(target.name)) throw directoryUnavailable();
      const token=await dependencies.tokenProvider(signal);
      if (signal.aborted || !/^[\x21-\x7e]{1,32768}$/.test(token)) throw directoryUnavailable();
      const url=`https://management.azure.com/subscriptions/${config.subscriptionId}/resourceGroups/${encodeURIComponent(target.resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(target.name)}?api-version=2025-03-01`;
      const response=await fetchImpl(url,{method:"GET",headers:{Authorization:`Bearer ${token}`},cache:"no-store",redirect:"error",signal});
      if (response.redirected || (response.url && response.url!==url)) throw directoryUnavailable();
      if(response.status===404){void response.body?.cancel().catch(()=>{});return null;}
      if(!response.ok){void response.body?.cancel().catch(()=>{});throw directoryUnavailable();}
      const raw:unknown=await response.json();
      if(signal.aborted || !raw || typeof raw!=="object" || Array.isArray(raw)) throw directoryUnavailable();
      const identity=(raw as {identity?:unknown}).identity;
      if(identity===undefined || identity===null) return null;
      if(typeof identity!=="object" || Array.isArray(identity)) throw directoryUnavailable();
      const record=identity as Record<string,unknown>;
      for(const key of ["principalId","type","tenantId"]) if(record[key]!==undefined && typeof record[key]!=="string") throw directoryUnavailable();
      return {principalId:record.principalId as string|undefined,type:record.type as string|undefined,tenantId:record.tenantId as string|undefined};
    }catch{throw directoryUnavailable();}
  };
}
export function createAppDirectoryRuntime(dependencies:RuntimeDependencies={}) {
  const config=loadAppDirectoryConfig(dependencies.env);
  if(!config) return {lookup:async (_input:Parameters<ReturnType<typeof createAppDirectoryService>["lookup"]>[0]):Promise<never>=>{throw directoryUnavailable();}};
  let credential=dependencies.credential;
  const identityReader=createRuntimeIdentityReader(config,{fetchImpl:dependencies.fetchImpl,tokenProvider:async signal=>{
    credential??=new DefaultAzureCredential();
    const result=await withDirectoryDeadline(innerSignal=>credential!.getToken("https://management.azure.com/.default",{abortSignal:AbortSignal.any([signal,innerSignal])}),5000);
    if(!result?.token)throw directoryUnavailable();return result.token;
  }});
  return createAppDirectoryService({config,authenticate:authorization=>validateAppDirectoryToken(authorization,config,{jwks:dependencies.jwks}),
    loadApp:dependencies.loadApp??(async id=>prisma.appRequest.findUnique({where:{id},select:{azureResourceGroup:true,azureWebAppName:true,lastPublishedAt:true,publishStatus:true,submittedConfig:true,template:{select:{slug:true}}}})),
    readRuntimeIdentity:identityReader,
    directory:dependencies.directory??{findEligibleUserByEmail:email=>getPortalDirectory().findEligibleUserByEmail(email),searchGroups:query=>getPortalDirectory().searchGroups(query)},
    ledger:dependencies.ledger??createDirectoryLookupLedger(prisma),
  });
}
export async function lookupManagedAppDirectory(input:Parameters<ReturnType<typeof createAppDirectoryService>["lookup"]>[0]) {
  try{return await createAppDirectoryRuntime().lookup(input);}
  catch(error){if(error instanceof DirectoryLookupError)throw error;throw directoryUnavailable();}
}
