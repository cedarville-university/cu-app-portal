targetScope = 'resourceGroup'
param environmentName string = 'cula-rimp-import-env'
param pullIdentity string = 'cula-rimp-import-pull'
param recoveryVault string = 'kv-cul-key-jhemzpr4hduem'
param audience string = '420be1cc-9b1b-4e08-8c84-2401e34a0819'
// Previously scanned PostgreSQL 16 worker runtime. Override its entry point.
var image = 'cularimpiqif7jtatmvw6.azurecr.io/database-backup@sha256:10f524958cc88e7347d7b469518c1dc0d3e713201d86df43687271d8ba06eb86'
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' existing = { name: recoveryVault }
resource pull 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: pullIdentity }
resource env 'Microsoft.App/managedEnvironments@2024-03-01' existing = { name: environmentName }
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
 name:'cu-launch-backup-key'
 location:resourceGroup().location
}
resource reader 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
 name: guid(resourceGroup().id,'backup-key-getter')
 properties: {
   roleName: 'CU Launch backup key get only ${uniqueString(resourceGroup().id)}'
   type:'CustomRole'
   assignableScopes:[resourceGroup().id]
   permissions:[{
     actions:[]
     notActions:[]
     dataActions:['Microsoft.KeyVault/vaults/secrets/getSecret/action']
     notDataActions:[]
   }]
 }
}
resource read 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
 name:guid(vault.id,identity.id,reader.id)
 scope:vault
 properties:{principalType:'ServicePrincipal',principalId:identity.properties.principalId,roleDefinitionId:reader.id}
}
var releaseCode = loadTextContent('../../workers/database-backup/release-key.cjs')
resource job 'Microsoft.App/jobs@2025-01-01' = {
 name:'cu-launch-backup-key'
 location:resourceGroup().location
 dependsOn:[read]
 identity:{
  type:'UserAssigned'
  userAssignedIdentities:{'${pull.id}':{},'${identity.id}':{}}
 }
 properties:{
  environmentId:env.id
  workloadProfileName:'Consumption'
  configuration:{
   triggerType:'Schedule'
   replicaTimeout:180
   replicaRetryLimit:0
   scheduleTriggerConfig:{cronExpression:'* * * * *',parallelism:1,replicaCompletionCount:1}
   registries:[{server:split(image,'/')[0],identity:pull.id}]
  }
  template:{
   containers:[{
    name:'release'
    image:image
    resources:{cpu:json('0.5'),memory:'1Gi'}
    command:['node']
    args:['-e', '${releaseCode}\nmain().catch(()=>{console.error("Backup key job failed");process.exitCode=1})']
    env:[
      {name:'RELEASE_CLIENT_ID',value:identity.properties.clientId}
      {name:'DIRECTORY_AUDIENCE',value:audience}
      {name:'RELEASE_VAULT',value:recoveryVault}
    ]
   }]
  }
 }
}
output expectedIdentity string = '${identity.properties.principalId}/${identity.properties.clientId}'
