param location string = resourceGroup().location
param environmentId string
param registryHost string
param imageDigest string
param pullIdentityResourceId string
param databaseSecretUri string
param vaultReaderIdentityResourceId string

// No ingress. Only the system-assigned identity is used for Microsoft Graph.
resource enrollment 'Microsoft.App/containerApps@2025-01-01' = {
  name: 'cu-launch-mcp-enrollment'
  location: location
  tags: { workload: 'mcp-enrollment' }
  identity: {
    type: 'SystemAssigned, UserAssigned'
    userAssignedIdentities: {
      '${pullIdentityResourceId}': {}
      '${vaultReaderIdentityResourceId}': {}
    }
  }
  properties: {
    environmentId: environmentId
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [
        { server: registryHost, identity: pullIdentityResourceId }
      ]
      secrets: [
        { name: 'database', keyVaultUrl: databaseSecretUri, identity: vaultReaderIdentityResourceId }
      ]
    }
    template: {
      scale: { minReplicas: 1, maxReplicas: 1 }
      containers: [
        {
          name: 'enrollment'
          image: '${registryHost}/mcp-enrollment@${imageDigest}'
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [
            { name: 'DATABASE_URL', secretRef: 'database' }
          ]
        }
      ]
    }
  }
}
output enrollmentPrincipalId string = enrollment.identity.principalId
