---
name: cu-launch-utilities
description: Use when a CU Launch app needs user or group access restrictions, email or group-name lookup, an in-app Access page, Cedarville account switching, employee/staff/faculty/student audiences, Azure WebJobs, recurring schedules, execution checks, or pause/resume.
---

# CU Launch Utilities

Use the utility references here to extend a CU Launch app in its own managed repository. Start with the reference matching the user's requested operation.

## Available utilities

| Utility | Reference |
| --- | --- |
| Standard Access page, individual users, auth_employee/auth_staff/auth_faculty/auth_student, group restrictions and access administrators | [Access control](references/access-control.md) |
| Email and group-name lookup through CU Launch from an app's Access page | [Managed directory lookup](references/directory-lookup.md) |
| Azure WebJobs, cron schedules, user-selected time zones, execution checks, and pause/resume | [WebJobs and scheduling](references/webjobs.md) |

## Work in the correct app

For a named app, use the workspace skill's app discovery and access rules to identify the accessible app and managed repository. Read the app-local CU Launch skill, deployment manifest and publishing docs. Preserve existing custom instructions. Follow [Customize Safely](../cedarville-app-portal-workspace/SKILL.md#customize-safely), including secure Git access and the intended checkout checks. Honor quiet NOT_FOUND and permission denials. Continue within the user's authorized scope, and reuse approval already supplied in this chat.

The WebJob recipe extends the app's existing GitHub deployment workflow using its existing app-scoped identity. Explain the deployment effect before an authorized default-branch push. Use CU Launch's normal workflow for first publish and app lifecycle operations. Keep ordinary portal settings changes within the existing tool contract. A requested utility can use the provider operations documented in its reference for the verified app target. Keep credentials in the existing secure authentication mechanism and respect provider access denials.

## Verify the requested outcome

For access control, verify actual protected page/API/action entry points, separate administrator authority, account switching, database persistence, concurrent edits and outage denial. When directory lookup is installed, test its administrator/CSRF checks and selected immutable identities before granting. The [Access assets contract](assets/access-control/README.md) defines the UI, policy, identity and transaction behavior. Copying assets alone is not installation.

Implement and test the utility through its normal app entry point. For a scheduled job, confirm scheduled executions and actual output, then verify pause or resume when requested. Distinguish local changes, pushed code, deployed code, job registration and successful execution. Record the app-specific setup, timestamps and verification in its publishing lessons. Describe limitations using the checks actually performed.

## Maintain this collection

Add each similar, verified app operation as a focused reference under references/ and add its discovery terms and link to this skill. Include its applicability, prerequisites, implementation steps, verification, and recovery or stop behavior. Link existing workspace or app guidance when it already covers an operation. Keep runtime assumptions and the boundary of live verification explicit.
