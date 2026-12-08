import { requirePortalPageAccess } from "@/features/portal-access/page-guard";
import type { Metadata } from "next";
import React from "react";
import Link from "next/link";
import { LaunchRocketIcon } from "@/components/launch-rocket-icon";
import { OnboardingProgress } from "@/features/onboarding/step-shell";
import { getActiveTemplateGroups } from "@/features/templates/catalog";
import { getTemplatePolicy } from "@/features/templates/policy";

export const metadata: Metadata = { title: "Launch New App" };

export default async function CreatePage() {
  await requirePortalPageAccess();
  const templateGroups = getActiveTemplateGroups();

  return (
    <main>
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <Link href="/">Home</Link>
        <span className="breadcrumb__sep" aria-hidden="true">/</span>
        <span aria-current="page">Launch New App</span>
      </nav>

      <div className="page-header">
        <h1>Launch New App</h1>
        <p>Choose a template to launch your CU Launch app.</p>
      </div>

      <OnboardingProgress currentStage="Start" />

      <div className="form-stack">
        {templateGroups.map((group) => (
          <section key={group.category} aria-labelledby={`${group.category}-templates-heading`}>
            <h2 id={`${group.category}-templates-heading`}>{group.label}</h2>
            <div className="grid grid--2">
              {group.templates.map((template) => (
                <div key={template.id} className="card card--interactive card--navy-border">
                  <div className="card__title">{template.name}</div>
                  <p className="card__desc">{template.decisionSummary}</p>
                  <ul className="template-best-for">
                    {template.bestFor.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginBottom: "1rem" }}>
                    <span className="badge badge--default">Database: {template.features.database.mode}</span>
                    <span className="badge badge--default">
                      Access: {getTemplatePolicy(template).audience.public ? "Choose sign-in or public" : "Cedarville sign-in required"}
                    </span>
                  </div>
                  <Link href={`/create/${template.slug}`} className="btn btn--primary-solid btn--sm">
                    <LaunchRocketIcon />
                    Launch App
                  </Link>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
