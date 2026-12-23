targetScope = 'resourceGroup'

param location string = resourceGroup().location
param credentialVault string
param publisherIdentity string
var suffix = uniqueString(resourceGroup().id, 'database-backups')
resource publisher 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: publisherIdentity }
resource credentials 'Microsoft.KeyVault/vaults@2023-07-01' existing = { name: credentialVault }
resource recovery 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-cul-key-${suffix}'
  location: location
  properties: {
    tenantId: tenant().tenantId
    sku: { family:'A', name:'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
  }
}
// Only the existing publisher can escrow identities. No read, list, or delete.
resource writer 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id,'backup-secret-setter')
  properties: {
    roleName: 'CU Launch backup secret writer ${suffix}'
    type: 'CustomRole'
    assignableScopes: [resourceGroup().id]
    permissions: [{
      actions: []
      notActions: []
      dataActions: ['Microsoft.KeyVault/vaults/secrets/setSecret/action']
      notDataActions: []
    }]
  }
}
resource escrow 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(recovery.id,publisher.id,writer.id)
  scope: recovery
  properties: { roleDefinitionId: writer.id, principalId: publisher.properties.principalId, principalType: 'ServicePrincipal' }
}
resource save 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(credentials.id,publisher.id,writer.id)
  scope: credentials
  properties: { roleDefinitionId: writer.id, principalId: publisher.properties.principalId, principalType: 'ServicePrincipal' }
}
output recoveryVault string = recovery.name
