---
title: Frequently Asked Questions
description: Answers to common questions about apps, GitHub, Azure, access, and publishing.
lastReviewed: 2026-09-02
owner: Cedarville IT
---

# Frequently Asked Questions

## Do I need to know how to program?

No. Recommended Templates and the portal workflow are designed for first-time users. You may still work with Codex or a developer to customize behavior beyond the starter.

## What is GitHub, and why does the portal use it?

GitHub is a managed online place for app code and change history. It gives Codex, reviewers, collaborators, and Azure publishing one supported source for the app.

## What is Azure?

Azure is Microsoft's cloud platform. The portal uses Azure App Service to run each published web app. Apps may also receive an app-specific database and secure secret storage when required.

## Which template should I choose?

Choose the Recommended Template whose examples most closely resemble your project. Use a Developer Starter only when a developer has identified the needed runtime or service type.

## Can I change templates later?

Not as a simple switch. A template shapes the starter code and available features. Ask Codex or a developer whether adapting the current app or creating a new one is safer.

## Does publishing make my app public?

No. Publishing makes the app run in Azure. At creation, choose either **Cedarville sign-in required** or **Openly public on the internet**. An openly public app can be used by anyone who knows or discovers its address. Cedarville sign-in limits entry to people who can sign in with their Cedarville account.

## Is Share in Portal the same as making my app public?

No. **Share in Portal** lets signed-in Cedarville portal users see the app's name, description, and link. It does not change who can open the published app.

## Does creating a starter publish it?

No. **Launch App** makes the starter and its managed repository, then stops. **Publish the starter now** starts Azure publishing immediately and is the only publish confirmation for an unchanged starter. **Customize it with Codex first** leads through GitHub access and setup before a later **Publish to Azure** action.

## Do I need a GitHub account?

Not to publish an unchanged generated starter. You need one when Codex or a person must access the private repository. If you do not have one, the wizard opens GitHub signup and explains how to choose a username. After signup, enter that username - not your email address or display name. It appears after `github.com/` in your profile address. The portal then sends and confirms the repository invitation.

## What do I need before using Codex?

On Windows, install Git from **Company Portal**. On macOS, Git should be installed automatically by Cedarville login scripts; if Git is unavailable, contact Cedarville IT for help. After Git is installed, completely quit and reopen Codex. For a generated app, make a new empty folder. For an app already on your computer, use its existing folder. In Codex, create a **local Codex project** from that folder and make it primary. Start the task inside the project; do not use Quick chat or a standalone task. The portal prompt handles Git commands and uses secure browser sign-in for GitHub. Never provide a password, personal access token, or SSH key.

## What should I do when Codex asks for permission?

Read the request and allow only what the current app task needs. It is normal to allow the selected app folder, normal development commands, and secure browser sign-in that you complete yourself. Choose **Allow once** when it is available, unless Cedarville IT has approved a broader established workflow. Do not approve unrelated folders or applications, and never provide passwords, tokens, private keys, or portal credentials.

## How do I resume setup, open an app, or manage it?

In **My Apps**, **Continue Setup** resumes the first-publish wizard and **Open app** opens the live site. To manage an app, select its name or choose **App details** from the more options menu.

## What happens after someone changes the code?

The change must be committed and pushed to the portal-managed GitHub repository’s default branch. Push-to-deploy is enabled by default for new apps, so pushes after first publish deploy automatically. In **App details**, open **Deployment** and select **Disable Auto-Deploy** to publish manually with **Publish to Azure**. **Enable Auto-Deploy** turns it back on. Existing apps retain their saved setting.

## Can another person help manage my app?

Yes. The owner or an administrator can invite a Cedarville coworker as a collaborator. The collaborator accepts through Cedarville sign-in and requests separate GitHub access when needed.

## What does Repair Publishing Setup do?

It refreshes portal-managed GitHub and Azure publishing credentials and settings. It does not delete resources, change your app's code, or start a deployment.

## Where should passwords and API keys go?

Use the app's Environment Variables area when instructed. Do not place real values in code, GitHub files, documentation, screenshots, chat messages, or email.

## Can I delete the portal record but keep the live app?

Yes, because deletion scopes are separate. However, if you remove the portal record and keep GitHub or Azure, those resources will no longer appear in My Apps and may require manual IT assistance later.

## Can deletion be undone?

Do not assume it can. Deleting a GitHub repository or Azure deployment may permanently remove code, history, configuration, or data. Coordinate and preserve anything required before deleting.

## What should I include in a support request?

Include the app name, support reference, approximate time, action selected, and exact on-screen message. Never include passwords, secret values, private keys, or environment-variable contents.

## How do I share my MCP plugin with a coworker?

1. Check which data and tools the server makes available, including any tools that can change data.
2. As the server owner, open **My Apps**, choose the published MCP server and find **MCP server access** on **Overview**. Enter a Cedarville email or find an Entra security group. Grant access and wait for **Active**. Only direct members of a security group qualify.
3. Share the plugin with the same people in ChatGPT. Ask each person to open the link, choose **Connect**, sign in with their own Cedarville account and try a read-only tool.

Recipients can use the server without becoming collaborators. To revoke access, remove the person or group from both CU Launch and ChatGPT. Check for overlapping groups. A signed-in session may continue until its access token expires.
