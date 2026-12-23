targetScope = 'resourceGroup'

param location string = resourceGroup().location
param namespaceName string
param portalPrincipalId string
param environmentName string
param registryName string
param pullIdentityName string
param imageDigest string = ''
param sources object = {}
param backupServer string = 'psql-cu-apps-published'
param backupGroup string = 'rg-cu-apps-published'
param scheduleHold string = 'cmwttx2ow003gr8j48a7jm1fn'
param publisherVault string = 'cularimp-iqif7jtatmvw6-k'
param publisherIdentity string = 'cu-launch-publish-worker'
param directoryAudience string = '420be1cc-9b1b-4e08-8c84-2401e34a0819'
param adminLogin string = 'portaladmin'
param exportSecretNames object = {}
param deployJobs bool = false
param logWorkspaceName string = 'cula-rimp-import-logs'
param actionGroupIds array = []

var suffix = uniqueString(resourceGroup().id, 'database-backups')
var sender = subscriptionResourceId('Microsoft.Authorization/roleDefinitions','69a216fc-b8fb-44d8-bc22-1f3c2cd27a39')
var receiver = subscriptionResourceId('Microsoft.Authorization/roleDefinitions','4f6d3b9b-027b-4f4c-9142-0e5a2a2247e0')
var blobReader = subscriptionResourceId('Microsoft.Authorization/roleDefinitions','2a2b9908-6ea1-4ae2-8e65-a410df84e7d1')
var blobWriter = subscriptionResourceId('Microsoft.Authorization/roleDefinitions','ba92f5b4-2d11-453d-a403-e96b0029c9fe')
var secretsReader = subscriptionResourceId('Microsoft.Authorization/roleDefinitions','4633458b-17de-408a-b874-0445c86b69e6')

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'cu-launch-backup'
  location: location
}
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-cul-bak-${suffix}'
  location: location
  properties: {
    tenantId: tenant().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
  }
}
resource secrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id,identity.id,secretsReader)
  properties: { principalId: identity.properties.principalId, principalType: 'ServicePrincipal', roleDefinitionId: secretsReader }
}
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'culbak${suffix}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}
resource service 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {}
}
resource container 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: service
  name: 'backups'
  properties: { publicAccess: 'None' }
}
resource retention 'Microsoft.Storage/storageAccounts/managementPolicies@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    policy: {
      rules: [{
        name: 'expire-backups'
        enabled: true
        type: 'Lifecycle'
        definition: {
          filters: { blobTypes: ['blockBlob'], prefixMatch: ['backups/'] }
          actions: { baseBlob: { delete: { daysAfterCreationGreaterThan: 30 } } }
        }
      }]
    }
  }
}
resource download 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: container
  name: guid(container.id,portalPrincipalId,blobReader)
  properties: { principalId: portalPrincipalId, principalType: 'ServicePrincipal', roleDefinitionId: blobReader }
}
resource upload 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: container
  name: guid(container.id,identity.id,blobWriter)
  properties: { principalId: identity.properties.principalId, principalType: 'ServicePrincipal', roleDefinitionId: blobWriter }
}
resource bus 'Microsoft.ServiceBus/namespaces@2024-01-01' existing = { name: namespaceName }
resource queue 'Microsoft.ServiceBus/namespaces/queues@2024-01-01' = {
  parent: bus
  name: 'database-backups'
  properties: { defaultMessageTimeToLive: 'PT15M', maxDeliveryCount: 5 }
}
resource queueAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for role in [sender,receiver]: {
  scope: queue
  name: guid(queue.id,identity.id,role)
  properties: { principalId: identity.properties.principalId, principalType: 'ServicePrincipal', roleDefinitionId: role }
}]
resource pull 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: pullIdentityName }
resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = { name: environmentName }
resource publisher 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: publisherIdentity }
resource adminVault 'Microsoft.KeyVault/vaults@2023-07-01' existing = { name: publisherVault }
var common = [
  {name:'BACKUP_DIRECTORY_AUDIENCE',value:directoryAudience}
  {name: 'BACKUP_SERVER', value: backupServer}
  {name: 'BACKUP_GROUP', value: backupGroup}
  {name: 'BACKUP_VAULT', value: vault.name}
  {name: 'BACKUP_SCHEDULE_HOLD', value: scheduleHold}
  {name: 'BACKUP_SOURCES', value: string(sources)}
]
var names = union({ DATABASE_URL: 'backup-portal-url' },exportSecretNames)
var jobSecrets = [for entry in items(names): {
  name: toLower(replace(entry.key,'_','-'))
  keyVaultUrl: 'https://${vault.name}${az.environment().suffixes.keyvaultDns}/secrets/${entry.value}'
  identity: identity.id
}]
var secretEnv = [for entry in items(names): { name: entry.key, secretRef: toLower(replace(entry.key,'_','-')) }]
resource jobs 'Microsoft.App/jobs@2025-01-01' = [for scheduler in [true,false]: if (deployJobs) {
  name: scheduler ? 'cu-launch-backup-scheduler' : 'cu-launch-backup-worker'
  location: location
  dependsOn: [secrets,upload,queueAccess]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {}, '${pull.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: scheduler ? 'Schedule' : 'Event'
      replicaTimeout: scheduler ? 120 : 1200
      replicaRetryLimit: 1
      scheduleTriggerConfig: scheduler ? {
        cronExpression: '* * * * *'
        parallelism: 1
        replicaCompletionCount: 1
      } : null
      eventTriggerConfig: scheduler ? null : {
        parallelism: 1
        replicaCompletionCount: 1
        scale: {
          minExecutions: 0
          maxExecutions: 1
          pollingInterval: 15
          rules: [{
            name: 'backups'
            type: 'azure-servicebus'
            identity: identity.id
            metadata: { namespace: bus.name, queueName: queue.name, messageCount: '1' }
          }]
        }
      }
      registries: [{server: '${registryName}.azurecr.io', identity: pull.id}]
      secrets: jobSecrets
    }
    template: {
      containers: [{
        name: 'backup'
        image: '${registryName}.azurecr.io/database-backup@${imageDigest}'
        resources: {cpu: json('1'), memory: '2Gi'}
        env: concat(common,[
          { name: 'BACKUP_CLIENT_ID', value: identity.properties.clientId }
          { name: 'BACKUP_MODE', value: scheduler ? 'scheduler' : 'worker' }
          { name: 'BACKUP_NAMESPACE', value: '${bus.name}.servicebus.windows.net' }
          { name: 'BACKUP_STORAGE_ACCOUNT', value: storage.name }
        ],secretEnv)
      }]
    }
  }
}]
resource portalSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: 'backup-portal-url'
}
resource readPortal 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (deployJobs) {
  name: guid(portalSecret.id,publisher.id,secretsReader)
  scope: portalSecret
  properties: { principalId:publisher.properties.principalId,principalType:'ServicePrincipal',roleDefinitionId:secretsReader }
}
// Provisioning is a separate job in the existing publishing trust boundary.
// No export containers receive the admin reference or publisher identity.
resource provision 'Microsoft.App/jobs@2025-01-01' = if (deployJobs) {
  name: 'cu-launch-backup-provision'
  location: location
  dependsOn: [readPortal]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${publisher.id}': {}, '${pull.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Schedule'
      replicaTimeout: 240
      replicaRetryLimit: 0
      scheduleTriggerConfig: {cronExpression:'* * * * *',parallelism:1,replicaCompletionCount:1}
      registries: [{server:'${registryName}.azurecr.io',identity:pull.id}]
      secrets: [
        { name:'database-url', keyVaultUrl:'${vault.properties.vaultUri}secrets/backup-portal-url', identity:publisher.id }
        { name:'publisher-admin', keyVaultUrl:'${adminVault.properties.vaultUri}secrets/publish-postgres-admin-password', identity:publisher.id }
      ]
    }
    template: {
      containers: [{
        name: 'provision'
        image: '${registryName}.azurecr.io/database-backup@${imageDigest}'
        resources: {cpu:json('0.5'),memory:'1Gi'}
        env: concat(common,[
          {name:'DATABASE_URL',secretRef:'database-url'}
          {name:'BACKUP_MODE',value:'provision'}
          {name:'BACKUP_CLIENT_ID',value:publisher.properties.clientId}
          {name:'BACKUP_RECOVERY_VAULT',value:'kv-cul-key-${suffix}'}
          {name:'AZURE_PUBLISH_POSTGRES_ADMIN_USER',value:adminLogin}
          {name:'AZURE_PUBLISH_POSTGRES_ADMIN_PASSWORD',secretRef:'publisher-admin'}
        ])
      }]
    }
  }
}
output account string = storage.name
output credentialVault string = vault.name

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = { name: logWorkspaceName }
resource alerts 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = if (deployJobs) {
  name: 'cu-launch-backup-health'
  location: location
  kind: 'LogAlert'
  properties: {
    displayName: 'CU Launch backup failure, stale archive or missing scheduler heartbeat'
    enabled: true
    severity: 2
    scopes: [logs.id]
    evaluationFrequency: 'PT5M'
    windowSize: 'PT15M'
    skipQueryValidation: true
    criteria: {
      allOf: [{
        query: '''
ContainerAppConsoleLogs_CL
| where ContainerName_s in ("backup","provision")
| summarize heartbeats=countif(Log_s contains "Backup scheduler completed"), provisions=countif(Log_s contains "Backup provisioner completed"), failures=countif(Log_s contains "Backup failed" or Log_s contains "Backup job failed" or Log_s contains "Stale scheduled backup")
| where heartbeats == 0 or provisions == 0 or failures > 0
'''
        timeAggregation: 'Count'
        operator: 'GreaterThan'
        threshold: 0
      }]
    }
    actions: {actionGroups: actionGroupIds}
  }
}
