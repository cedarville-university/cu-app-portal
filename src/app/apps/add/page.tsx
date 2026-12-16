import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { AddExistingAppForm } from "@/features/repository-imports/add-existing-app-form";
import { OnboardingProgress } from "@/features/onboarding/step-shell";

type SourcePath = "github" | "local" | null;

function getSourcePath(value: string | string[] | undefined): SourcePath {
  const source = Array.isArray(value) ? value[0] : value;

  return source === "github" || source === "local" ? source : null;
}

function SupportedAppsHelp() {
  return (
    <details
      className="card"
      style={{
        maxWidth: "760px",
        marginBottom: "1.25rem",
        padding: "0.75rem 1rem",
      }}
    >
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
        What kinds of apps can I add?
      </summary>
      <p style={{ marginTop: "0.75rem", color: "var(--text-secondary)" }}>
        For people who work with code: the portal recognizes root Next.js apps,
        Express apps, Python FastAPI apps, and plain static Python apps with a
        root index.html for Azure App Service publishing.
      </p>
    </details>
  );
}

export const metadata: Metadata = { title: "Add Existing App" };

export default async function AddExistingAppPage({
  searchParams,
}: {
  searchParams: Promise<{
    source?: string | string[];
    repositoryUrl?: string | string[];
    appName?: string | string[];
  }>;
}) {
  const userId = await getCurrentUserIdOrNull();
  const { source, repositoryUrl, appName } = await searchParams;
  const selectedSource = getSourcePath(source) ?? "github";
  const initialRepositoryUrl = Array.isArray(repositoryUrl)
    ? repositoryUrl[0]
    : repositoryUrl;
  const initialAppName = Array.isArray(appName) ? appName[0] : appName;
  const githubInitialValues = {
    repositoryUrl: initialRepositoryUrl,
    appName: initialAppName,
  };

  if (!userId) {
    redirect("/");
  }

  return (
    <main>
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <Link href="/">Home</Link>
        <span className="breadcrumb__sep" aria-hidden="true">
          /
        </span>
        <Link href="/apps">My Apps</Link>
        <span className="breadcrumb__sep" aria-hidden="true">
          /
        </span>
        <span aria-current="page">Add Existing App</span>
      </nav>

      <div className="page-header">
        <h1>Add Existing App</h1>
        <p>
          {selectedSource === "github"
            ? "Bring your GitHub app into the portal so it can help you put it online when you’re ready."
            : "Create a private online home for the app files that are currently only on your computer."}
        </p>
      </div>

      <OnboardingProgress currentStage="Start" />

      <SupportedAppsHelp />

      <div style={{ display: "grid", gap: "1.25rem", maxWidth: "760px" }}>
        {selectedSource === "github" ? (
          <div className="card">
          <h2 style={{ fontSize: "1.15rem", marginBottom: "0.5rem" }}>
            Already on GitHub
          </h2>
          <p style={{ color: "var(--text-secondary)", marginBottom: "1rem" }}>
            GitHub is a secure website where app files can be saved online.
            Paste your app&rsquo;s web address. Starting an import copies its code and Git history
            into a managed repository. A repository already in the shared organization stays in place.
            If you already have access to its CU Launch app, the portal opens it without applying these choices.
            This step does not publish your app.
          </p>
          <AddExistingAppForm initialValues={githubInitialValues} />
          </div>
        ) : null}

        {selectedSource === "local" ? (
          <div className="card card--gold-border">
            <h2 style={{ fontSize: "1.15rem", marginBottom: "0.5rem" }}>
              Only on my computer
            </h2>
            <p style={{ color: "var(--text-secondary)", marginBottom: "1rem" }}>
              CU Launch will create a managed GitHub repository with setup instructions.
              Your local files stay on your computer until you upload them in the next step.
            </p>
            <AddExistingAppForm localKey={randomUUID()} />
          </div>
        ) : null}
      </div>
    </main>
  );
}
