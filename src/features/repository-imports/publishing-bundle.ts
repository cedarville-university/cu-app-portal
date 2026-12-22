import { buildDeploymentManifest } from "@/features/generation/deployment-manifest";
import { disablePushTriggerForAzureWorkflow } from "@/features/publishing/disable-push-trigger";
import {
  LEGACY_PUBLISH_SKILL_PATH,
  PORTAL_SKILL_PATH,
  buildLegacyPublishToAzureStub,
  buildManagedAppPortalSkill,
  isCanonicalManagedAppPortalSkill,
  isCurrentManagedAppPortalSkill,
} from "@/features/generation/portal-skill";
import {
  HTTP_SERVER_START_PATH,
  IMPORTED_EXPRESS_RUNTIME,
  IMPORTED_NEXT_RUNTIME,
  PUBLISHING_BUNDLE_PATHS,
  publishingBundlePathsForRuntime,
  type ImportedAppRuntime,
  type RepositoryFileMap,
} from "./compatibility";

import {
  importedFeaturesIssue,
  resolveImportedFeatures,
  type ImportedAppFeatures,
} from "./features";

type PublishingBundleInput = {
  appName: string;
  repositoryOwner: string;
  repositoryName: string;
  runtime: ImportedAppRuntime;
  files: RepositoryFileMap;
  features?: ImportedAppFeatures;
  allowPublishingPathConflicts?: boolean;
};

type PublishingBundlePlan = {
  filesToWrite: Record<string, string>;
};

const AZURE_LOGIN_WITH_READINESS_RETRY = `      - name: Azure login (attempt 1)
        id: azure_login_first
        continue-on-error: true
        uses: azure/login@v2
        with:
          client-id: \${{ secrets.AZURE_CLIENT_ID }}
          tenant-id: \${{ secrets.AZURE_TENANT_ID }}
          subscription-id: \${{ secrets.AZURE_SUBSCRIPTION_ID }}

      - name: Wait for Azure RBAC propagation
        if: steps.azure_login_first.outcome == 'failure'
        run: sleep 30

      - name: Azure login (attempt 2)
        id: azure_login_second
        if: steps.azure_login_first.outcome == 'failure'
        continue-on-error: true
        uses: azure/login@v2
        with:
          client-id: \${{ secrets.AZURE_CLIENT_ID }}
          tenant-id: \${{ secrets.AZURE_TENANT_ID }}
          subscription-id: \${{ secrets.AZURE_SUBSCRIPTION_ID }}

      - name: Wait for Azure RBAC propagation
        if: steps.azure_login_first.outcome == 'failure' && steps.azure_login_second.outcome == 'failure'
        run: sleep 60

      - name: Azure login (attempt 3)
        if: steps.azure_login_first.outcome == 'failure' && steps.azure_login_second.outcome == 'failure'
        uses: azure/login@v2
        with:
          client-id: \${{ secrets.AZURE_CLIENT_ID }}
          tenant-id: \${{ secrets.AZURE_TENANT_ID }}
          subscription-id: \${{ secrets.AZURE_SUBSCRIPTION_ID }}
`;

const NEXT_DEPLOY_WORKFLOW = `name: Deploy to Azure App Service

on:
  workflow_dispatch:
  push:
    branches:
      - main

env:
  AZURE_WEBAPP_NAME: \${{ secrets.AZURE_WEBAPP_NAME }}
  DEPLOY_PACKAGE_PATH: release

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 24

      - name: Install dependencies
        run: |
          if [ -f package-lock.json ]; then
            npm ci
          else
            npm install
          fi

      - name: Build application
        run: npm run build

      - name: Prepare deployment package
        run: |
          rm -rf "\${{ env.DEPLOY_PACKAGE_PATH }}"
          mkdir -p "\${{ env.DEPLOY_PACKAGE_PATH }}"
          cp -R .next "\${{ env.DEPLOY_PACKAGE_PATH }}/.next"
          cp -R node_modules "\${{ env.DEPLOY_PACKAGE_PATH }}/node_modules"
          cp package.json "\${{ env.DEPLOY_PACKAGE_PATH }}/"
          for file in package-lock.json next.config.js next.config.mjs next.config.ts next-env.d.ts prisma.config.ts; do
            if [ -f "$file" ]; then
              cp "$file" "\${{ env.DEPLOY_PACKAGE_PATH }}/"
            fi
          done
          for dir in public prisma; do
            if [ -d "$dir" ]; then
              cp -R "$dir" "\${{ env.DEPLOY_PACKAGE_PATH }}/$dir"
            fi
          done

${AZURE_LOGIN_WITH_READINESS_RETRY}

      - name: Deploy to Azure App Service
        uses: azure/webapps-deploy@v3
        with:
          app-name: \${{ env.AZURE_WEBAPP_NAME }}
          package: \${{ env.DEPLOY_PACKAGE_PATH }}
`;

const NODE_SERVER_DEPLOY_WORKFLOW = `name: Deploy to Azure App Service

on:
  workflow_dispatch:
  push:
    branches:
      - main

env:
  AZURE_WEBAPP_NAME: \${{ secrets.AZURE_WEBAPP_NAME }}

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 24

      - name: Install dependencies
        run: |
          if [ -f package-lock.json ]; then
            npm ci
          else
            npm install
          fi

${AZURE_LOGIN_WITH_READINESS_RETRY}

      - name: Deploy to Azure App Service
        uses: azure/webapps-deploy@v3
        with:
          app-name: \${{ env.AZURE_WEBAPP_NAME }}
          package: .
`;

const HTTP_SERVER_START = `from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path


port = int(os.environ.get("PORT", "8000"))
repository_root = Path(__file__).resolve().parents[1]
handler = partial(SimpleHTTPRequestHandler, directory=str(repository_root))

with ThreadingHTTPServer(("0.0.0.0", port), handler) as server:
    server.serve_forever()
`;

function usesNodePackageDefaults(runtime: ImportedAppRuntime) {
  return (
    runtime.framework === IMPORTED_NEXT_RUNTIME.framework ||
    runtime.framework === IMPORTED_EXPRESS_RUNTIME.framework
  );
}

function buildDeployWorkflow(runtime: ImportedAppRuntime) {
  if (runtime.framework === "express") {
    return NODE_SERVER_DEPLOY_WORKFLOW;
  }

  if (runtime.framework === "http-server") {
    return `name: Deploy to Azure App Service

on:
  workflow_dispatch:
  push:
    branches:
      - main

env:
  AZURE_WEBAPP_NAME: \${{ secrets.AZURE_WEBAPP_NAME }}

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Python
        uses: actions/setup-python@v5
        with:
          python-version: "3.14"

${AZURE_LOGIN_WITH_READINESS_RETRY}

      - name: Deploy to Azure App Service
        uses: azure/webapps-deploy@v3
        with:
          app-name: \${{ env.AZURE_WEBAPP_NAME }}
          package: .
`;
  }

  if (runtime.framework === "fastapi") {
    return `name: Deploy to Azure App Service

on:
  workflow_dispatch:
  push:
    branches:
      - main

env:
  AZURE_WEBAPP_NAME: \${{ secrets.AZURE_WEBAPP_NAME }}

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Python
        uses: actions/setup-python@v5
        with:
          python-version: "3.14"

${AZURE_LOGIN_WITH_READINESS_RETRY}

      - name: Deploy to Azure App Service
        uses: azure/webapps-deploy@v3
        with:
          app-name: \${{ env.AZURE_WEBAPP_NAME }}
          package: .
`;
  }

  return NEXT_DEPLOY_WORKFLOW;
}

function buildImportedManifest(
  appName: string,
  repositoryName: string,
  runtime: ImportedAppRuntime,
  features?: ImportedAppFeatures,
) {
  const selectedFeatures = resolveImportedFeatures(runtime, features);
  const manifest = buildDeploymentManifest(
    {
      templateSlug: "imported-web-app",
      appName,
      description: `Imported app ${appName}`,
      hostingTarget: "Azure App Service",
      ...selectedFeatures,
    },
    { runtime },
  );

  return `${JSON.stringify(
    {
      ...manifest,
      templateSlug: "imported-web-app",
      defaults: {
        ...manifest.defaults,
        githubRepository: repositoryName,
      },
    },
    null,
    2,
  )}\n`;
}

function updatePackageJson(
  rawPackageJson: string,
  runtime: ImportedAppRuntime,
) {
  const parsed = JSON.parse(rawPackageJson) as {
    scripts?: Record<string, string>;
    engines?: Record<string, string>;
    [key: string]: unknown;
  };
  let changed = false;

  if (runtime.framework === "nextjs" && !parsed.scripts?.start) {
    parsed.scripts = { ...parsed.scripts, start: "next start" };
    changed = true;
  }

  if (!parsed.engines?.node) {
    parsed.engines = { ...parsed.engines, node: ">=24" };
    changed = true;
  }

  return changed ? `${JSON.stringify(parsed, null, 2)}\n` : null;
}

function assertNoPublishingPathConflicts(
  files: RepositoryFileMap,
  runtime: ImportedAppRuntime,
) {
  for (const path of publishingBundlePathsForRuntime(runtime)) {
    if (path.startsWith("docs/publishing/")) continue;
    if (Object.prototype.hasOwnProperty.call(files, path)) {
      if (
        path === PORTAL_SKILL_PATH &&
        isCanonicalManagedAppPortalSkill(files[path])
      ) {
        continue;
      }

      throw new Error(`${path} already exists and will not be overwritten.`);
    }
  }
}

export function planPublishingBundle({
  appName,
  repositoryName,
  runtime,
  files,
  features,
  allowPublishingPathConflicts = false,
}: PublishingBundleInput): PublishingBundlePlan {
  const featureIssue = importedFeaturesIssue(runtime, resolveImportedFeatures(runtime, features));
  if (featureIssue) throw new Error(featureIssue);

  if (!allowPublishingPathConflicts) {
    assertNoPublishingPathConflicts(files, runtime);
  }

  const filesToWrite: Record<string, string> = {};
  const updatedPackageJson =
    usesNodePackageDefaults(runtime)
      ? updatePackageJson(files["package.json"], runtime)
      : null;

  if (updatedPackageJson) {
    filesToWrite["package.json"] = updatedPackageJson;
  }

  filesToWrite[".github/workflows/deploy-azure-app-service.yml"] =
    disablePushTriggerForAzureWorkflow(buildDeployWorkflow(runtime)
      .replace("name: Deploy to Azure App Service", "name: Deploy to Azure App Service\nrun-name: CU Launch ${{ inputs.cu_launch_attempt_id || github.sha }}")
      .replace("  workflow_dispatch:\n", "  workflow_dispatch:\n    inputs:\n      cu_launch_attempt_id:\n        description: CU Launch publish attempt\n        required: false\n        type: string\n      cu_launch_commit_sha:\n        description: Reviewed application commit for the first publish\n        required: false\n        type: string\n")
      .replace("        uses: actions/checkout@v4\n", "        uses: actions/checkout@v4\n        with:\n          ref: ${{ inputs.cu_launch_commit_sha || github.sha }}\n")).content;
  if (runtime.framework === "http-server") {
    filesToWrite[HTTP_SERVER_START_PATH] = HTTP_SERVER_START;
  }
  if (!isCurrentManagedAppPortalSkill(files[PORTAL_SKILL_PATH])) {
    filesToWrite[PORTAL_SKILL_PATH] = buildManagedAppPortalSkill();
  }
  filesToWrite[LEGACY_PUBLISH_SKILL_PATH] = buildLegacyPublishToAzureStub();
  filesToWrite["docs/publishing/azure-app-service.md"] =
    `# Publish to Azure App Service\n\nThis imported ${runtime.displayName} app is prepared for CU Launch-managed Azure publishing.\n\nPush-to-deploy is enabled by default for new managed apps. After first publish, pushes to the managed repository’s default branch publish automatically. Select **Disable Auto-Deploy** on the app details page to use manual **Publish to Azure** instead; **Enable Auto-Deploy** restores automatic publishing. Existing apps retain their saved deployment mode.\n`;
  filesToWrite["docs/publishing/lessons-learned.md"] =
    "# Publishing Lessons Learned\n\nRecord manual fixes and deployment blockers here.\n";
  for (const path of Object.keys(filesToWrite)) {
    if (path.startsWith("docs/publishing/") && Object.hasOwn(files, path)) delete filesToWrite[path];
  }
  filesToWrite["app-portal/deployment-manifest.json"] = buildImportedManifest(
    appName,
    repositoryName,
    runtime,
    features,
  );

  return { filesToWrite };
}
