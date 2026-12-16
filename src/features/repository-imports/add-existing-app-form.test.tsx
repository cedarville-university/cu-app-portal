import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addExistingAppFormAction } from "./actions";
import { AddExistingAppForm } from "./add-existing-app-form";

const mockUseFormStatus = vi.hoisted(() => vi.fn());

vi.mock("react-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom")>();

  return {
    ...actual,
    useFormStatus: mockUseFormStatus,
  };
});

vi.mock("./actions", () => ({
  addExistingAppFormAction: vi.fn(),
}));

beforeEach(() => {
  mockUseFormStatus.mockReturnValue({ pending: false });
});

afterEach(() => {
  cleanup();
});

describe("AddExistingAppForm", () => {
  it("submits explicit database and Cedarville login choices", () => {
    render(<AddExistingAppForm />);
    const database = screen.getByLabelText("Add a database");
    const login = screen.getByLabelText("Require Cedarville login");
    expect(database).toHaveValue("none");
    expect(login).toHaveValue("true");
    const data = new FormData(database.closest("form")!);
    expect(data.get("databaseProvider")).toBe("none");
    expect(data.get("entraLogin")).toBe("true");
  });

  it.each([undefined, "local-id"])("applies the same field limits and requires confirmation for public access (%s)", localKey => {
    render(<AddExistingAppForm localKey={localKey} />);
    expect(screen.getByLabelText(/app name/i)).toHaveAttribute("minLength", "2");
    expect(screen.getByLabelText(/description/i)).toHaveAttribute("maxLength", "500");
    fireEvent.change(screen.getByLabelText("Require Cedarville login"), { target: { value: "false" } });
    const confirmation = screen.getByRole("checkbox", { name: /anyone with the address/ });
    expect(confirmation).toBeRequired();
    fireEvent.click(confirmation);
    expect(new FormData(confirmation.closest("form")!).get("publicAcknowledgement")).toBe("true");
  });

  it("retains the local draft and public confirmation after a server validation error", async () => {
    vi.mocked(addExistingAppFormAction).mockResolvedValueOnce({
      error: "Check the highlighted fields.", fields: { appName: ["Enter at least 2 characters."] },
    });
    render(<AddExistingAppForm localKey="local-id" />);
    const name = screen.getByLabelText("Local App Name");
    const description = screen.getByLabelText("Local App Description");
    fireEvent.change(name, { target: { value: " X " } });
    fireEvent.change(description, { target: { value: "My draft" } });
    fireEvent.change(screen.getByLabelText("Require Cedarville login"), { target: { value: "false" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.submit(name.closest("form")!);
    expect(await screen.findByText("Enter at least 2 characters.")).toBeInTheDocument();
    expect(name).toHaveValue(" X ");
    expect(description).toHaveValue("My draft");
    expect(screen.getByRole("checkbox")).toBeChecked();
    expect(screen.getByLabelText("Require Cedarville login")).toHaveValue("false");
  });
  it("renders the repository analysis fields", () => {
    render(<AddExistingAppForm />);

    expect(screen.getByLabelText(/github repository url/i)).toHaveAttribute(
      "type",
      "url",
    );
    expect(screen.getByLabelText(/github repository url/i)).toBeRequired();
    expect(screen.getByLabelText(/github repository url/i)).toHaveAttribute(
      "placeholder",
      "https://github.com/owner/repo",
    );
    expect(screen.getByLabelText(/^app name$/i)).toHaveAttribute(
      "type",
      "text",
    );
    expect(screen.getByLabelText(/^app name$/i)).toBeRequired();
    expect(screen.getByLabelText(/^description$/i)).toHaveAttribute(
      "rows",
      "4",
    );
    expect(
      screen.getByRole("button", { name: /start import/i }),
    ).toHaveAttribute("type", "submit");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders repository lookup failures inline", () => {
    render(
      <AddExistingAppForm
        initialState={{
          error:
            "The portal could not find that repository on GitHub. Double-check the repository URL and make sure the repository is public so the portal can read it.",
        }}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The portal could not find that repository on GitHub. Double-check the repository URL and make sure the repository is public so the portal can read it.",
    );
  });

  it("prefills a safe restart with the original source and app name", () => {
    render(
      <AddExistingAppForm
        initialValues={{
          repositoryUrl:
            "https://github.com/external-org/campus-dashboard",
          appName: "Campus Dashboard",
        }}
      />,
    );

    expect(screen.getByLabelText(/github repository url/i)).toHaveValue(
      "https://github.com/external-org/campus-dashboard",
    );
    expect(screen.getByLabelText(/^app name$/i)).toHaveValue(
      "Campus Dashboard",
    );
  });
});
