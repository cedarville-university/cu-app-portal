import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShareLinkPanel } from "./share-link-panel";

vi.mock("./actions", () => ({ claimLaunchAliasAction: vi.fn() }));

afterEach(cleanup);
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
