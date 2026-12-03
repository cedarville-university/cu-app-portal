import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShareLinkPanel } from "./share-link-panel";
import { claimLaunchAliasAction } from "./actions";

vi.mock("./actions", () => ({ claimLaunchAliasAction: vi.fn() }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });
const props = { appRequestId: "app-123", appName: "Room Reservations", alias: null, shareUrl: null, canManage: true, available: true };

describe("share link panel", () => {
  it("suggests a readable alias for the owner to claim", () => {
    render(<ShareLinkPanel {...props} />);
    expect(screen.getByRole("textbox", { name: "Link name" })).toHaveValue("room-reservations");
    expect(screen.getByRole("button", { name: "Create share link" })).toBeEnabled();
  });

  it("shows collaborators the existing link but no claim form", () => {
    render(<ShareLinkPanel {...props} alias="room-reservations" shareUrl="https://www.cedarville.edu/launch/room-reservations" canManage={false} />);
    expect(screen.getByRole("textbox", { name: "Share link" })).toHaveValue("https://www.cedarville.edu/launch/room-reservations");
    expect(screen.queryByRole("button", { name: "Create share link" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change share link" })).not.toBeInTheDocument();
  });

  it("warns owners before changing a link and lets them cancel without changing it", () => {
    render(<ShareLinkPanel {...props} alias="original-name" shareUrl="https://www.cedarville.edu/launch/original-name" />);
    fireEvent.click(screen.getByRole("button", { name: "Change share link" }));
    expect(screen.getByRole("textbox", { name: "Link name" })).toHaveValue("original-name");
    expect(screen.getByText(/changing this share link will break the old link/i)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: /old share link will stop working/i })).not.toBeRequired();
    expect(screen.getByRole("button", { name: "Save share link" })).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "Link name" }), { target: { value: "new-name" } });
    expect(screen.getByRole("checkbox", { name: /old share link will stop working/i })).toBeRequired();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "Link name" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Share link" })).toHaveValue("https://www.cedarville.edu/launch/original-name");
  });

  it("uses the canonical link after another session changes it and the page refreshes", async () => {
    vi.mocked(claimLaunchAliasAction).mockResolvedValue({ error: null, alias: "my-new-name", shareUrl: "https://www.cedarville.edu/launch/my-new-name" });
    const view = render(<ShareLinkPanel {...props} alias="original-name" shareUrl="https://www.cedarville.edu/launch/original-name" />);
    fireEvent.click(screen.getByRole("button", { name: "Change share link" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Link name" }), { target: { value: "my-new-name" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /old share link will stop working/i }));
    fireEvent.click(screen.getByRole("button", { name: "Save share link" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Share link" })).toHaveValue("https://www.cedarville.edu/launch/my-new-name"));

    view.rerender(<ShareLinkPanel {...props} alias="other-session-name" shareUrl="https://www.cedarville.edu/launch/other-session-name" />);
    expect(screen.getByRole("textbox", { name: "Share link" })).toHaveValue("https://www.cedarville.edu/launch/other-session-name");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://www.cedarville.edu/launch/other-session-name"));
  });

  it("does not offer to change a link while its deployment is unavailable", () => {
    render(<ShareLinkPanel {...props} alias="original-name" shareUrl="/launch/original-name" available={false} />);
    expect(screen.queryByRole("button", { name: "Change share link" })).not.toBeInTheDocument();
    expect(screen.getByText(/work again when/i)).toBeVisible();
  });

  it("copies an absolute link and provides a manual fallback if clipboard access fails", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<ShareLinkPanel {...props} alias="room-reservations" shareUrl="/launch/room-reservations" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied"));
    expect(writeText).toHaveBeenCalledWith("http://localhost:3000/launch/room-reservations");
    writeText.mockRejectedValue(new Error("clipboard unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("selected"));
    expect(screen.getByRole("textbox", { name: "Share link" })).toHaveFocus();
  });

  it("does not offer a link to an unpublished app or a claim to a collaborator", () => {
    const view = render(<ShareLinkPanel {...props} available={false} />);
    expect(screen.queryByRole("button", { name: "Create share link" })).not.toBeInTheDocument();
    expect(screen.getByText(/publish your app/i)).toBeVisible();
    view.rerender(<ShareLinkPanel {...props} canManage={false} />);
    expect(screen.queryByRole("textbox", { name: "Link name" })).not.toBeInTheDocument();
  });
});
