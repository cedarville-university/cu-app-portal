param environmentName string
param publisherIdentity string
param pullIdentityName string
param credentialVault string
param publisherVault string
param image string
resource publisher 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: publisherIdentity }
resource pull 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: pullIdentityName }
resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = { name: environmentName }
resource bootstrap 'Microsoft.App/jobs@2025-01-01' = {
  name: 'cu-launch-backup-bootstrap'
  location: resourceGroup().location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${publisher.id}': {}, '${pull.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 180
      replicaRetryLimit: 0
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      registries: [{server:split(image,'/')[0],identity:pull.id}]
      secrets: [{
        name: 'portal'
        keyVaultUrl: 'https://${publisherVault}${az.environment().suffixes.keyvaultDns}/secrets/repository-import-database-url'
        identity: publisher.id
      }]
    }
    template: {
      containers: [{
        name: 'bootstrap'
        image: image
        command: ['node']
        args: ['-e', loadTextContent('../../workers/database-backup/bootstrap.cjs')]
        resources: {cpu: json('0.5'), memory:'1Gi'}
        env: [
          {name:'CLIENT_ID', value:publisher.properties.clientId}
          {name:'VAULT', value:credentialVault}
          {name:'DATABASE_URL', secretRef:'portal'}
          {name:'GRANTS_SQL', value:loadFileAsBase64('../../workers/database-backup/portal-grants.sql')}
        ]
      }]
    }
  }
}
