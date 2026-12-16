import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AppReadinessChecklist } from "./app-readiness-checklist";

describe("AppReadinessChecklist", () => {
  it("summarizes a published Cedarville-only app in plain language", () => {
    render(
      <AppReadinessChecklist
        repositoryReady
        publishingReady
        publishStatus="SUCCEEDED"
        audience="cedarville"
      />,
    );

    expect(
      screen.getByRole("heading", { name: "App readiness" }),
    ).toBeInTheDocument();
    expect(screen.getByText("The last publish succeeded. Check the app to confirm it is still online.")).toBeInTheDocument();
    expect(
      screen.getByText("Cedarville sign-in was requested. Test the app to confirm it requires sign-in."),
    ).toBeInTheDocument();
  });

  it("shows the last successful publication separately from a later failure", () => {
    render(<AppReadinessChecklist repositoryReady publishingReady publishStatus="FAILED"
      lastPublishedAt={new Date("2026-12-02T15:00:00Z")} audience="cedarville" />);
    expect(screen.getByText(/last successful publish on 12\/2\/2026/i)).toBeInTheDocument();
    expect(screen.getByText("The last publish did not complete.")).toBeInTheDocument();
    expect(screen.queryByText(/your app is online/i)).not.toBeInTheDocument();
  });

  it("warns when the app was made openly public", () => {
    render(
      <AppReadinessChecklist
        repositoryReady={false}
        publishingReady={false}
        publishStatus="NOT_STARTED"
        audience="public"
      />,
    );

    expect(
      screen.getByText(/anyone who knows or discovers its address can use it/i),
    ).toBeInTheDocument();
  });
});
