"use client";
import { useState } from "react";
export function KeyDownload({
  path,
  backupId,
}: {
  path: string;
  backupId: string;
}) {
  const [state, setState] = useState<"confirm" | "waiting" | "done" | "error">(
    "confirm",
  );
  async function download() {
    setState("waiting");
    try {
      const pair = await crypto.subtle.generateKey(
        {
          name: "RSA-OAEP",
          modulusLength: 3072,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: "SHA-256",
        },
        false,
        ["decrypt", "encrypt"],
      );
      const spki = new Uint8Array(
        await crypto.subtle.exportKey("spki", pair.publicKey),
      );
      const send = (body: object) =>
        fetch(path + "/key/release", {
          method: "POST",
          credentials: "same-origin",
          redirect: "error",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15000),
        });
      if (
        (
          await send({
            action: "confirm",
            confirmed: true,
            publicKey: btoa(String.fromCharCode(...spki)),
          })
        ).status !== 202
      )
        throw Error();
      const deadline = Date.now() + 210000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        const response = await send({ action: "collect" });
        if (response.status === 202) continue;
        if (response.status !== 200) throw Error();
        const { wrapped } = await response.json();
        const encrypted = Uint8Array.from(atob(wrapped), (char) =>
          char.charCodeAt(0),
        );
        const contents = new Uint8Array(
          await crypto.subtle.decrypt(
            { name: "RSA-OAEP" },
            pair.privateKey,
            encrypted,
          ),
        );
        const url = URL.createObjectURL(
          new Blob([contents], { type: "application/octet-stream" }),
        );
        contents.fill(0);
        const link = document.createElement("a");
        link.href = url;
        link.download = backupId + ".key.txt";
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        setState("done");
        return;
      }
      throw Error();
    } catch {
      setState("error");
    }
  }
  if (state === "confirm")
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void download();
        }}
      >
        <label>
          <input type="checkbox" required /> I understand that anyone with this
          key and the backup can read all its data.
        </label>
        <p>
          <button className="btn btn--primary" type="submit">
            Confirm and download key
          </button>
        </p>
      </form>
    );
  return (
    <div role="status">
      {state === "waiting"
        ? "Preparing your key. Keep this page open. This may take a minute or two."
        : state === "done"
          ? "Download requested. Check your browser downloads and store the key securely."
          : "The key could not be downloaded. Verify your identity again or contact CU Launch Operations."}
      {state !== "waiting" && (
        <p>
          <a href={path + "/key"}>Start again</a>
        </p>
      )}
    </div>
  );
}
