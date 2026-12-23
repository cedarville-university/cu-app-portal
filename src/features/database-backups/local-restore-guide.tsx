"use client";

import { useState } from "react";
import { localRestoreGuide } from "./local-restore";

function Command({ children }: { children: string }) {
  return (
    <pre className="wizard-prompt" style={{ overflowWrap: "anywhere" }}>
      <code style={{ userSelect: "all" }}>{children}</code>
    </pre>
  );
}

export function LocalRestoreGuide({
  backupId,
  snapshotAt,
  digest,
  postgresVersion,
  extensions,
}: {
  backupId: string;
  snapshotAt: Date;
  digest: string;
  postgresVersion: string;
  extensions: string[];
}) {
  const [index, setIndex] = useState(0);
  const guide = localRestoreGuide(backupId, snapshotAt);
  const platform = guide.platforms[index];
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <p>
        Download the encrypted backup and its matching key on a trusted device.
        Use a new private folder outside cloud sync. Keep the key out of chat,
        tickets and source control.
      </p>
      <label style={{ display: "block", marginBlock: "1.25rem" }}>
        Operating system
        <select
          className="form-control"
          value={index}
          onChange={(event) => setIndex(Number(event.target.value))}
          style={{
            display: "block",
            width: "100%",
            maxWidth: "24rem",
            marginTop: "0.4rem",
          }}
        >
          {guide.platforms.map(({ name }, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <h4>1. Install age</h4>
      <Command>{platform.install}</Command>
      <p>
        {platform.hint} For other installation options, see the{" "}
        <a href="https://github.com/FiloSottile/age#installation">
          age installation guide
        </a>
        .
      </p>
      <p>Check that age is available.</p>
      <Command>{guide.checkVersion}</Command>
      <h4>2. Verify the encrypted backup</h4>
      <p>
        Open PowerShell or Terminal in the private folder containing both
        downloads. If your browser renamed either file, adjust its name in the
        commands.
      </p>
      <Command>{platform.checksum}</Command>
      <p>
        Compare the SHA-256 hash with <code>{digest}</code>. Ignore
        capitalization. Stop if the values differ.
      </p>
      <h4>3. Decrypt the file</h4>
      <p>
        Make sure <code>{guide.dump}</code> does not already exist. This command
        writes an unencrypted copy.
      </p>
      <Command>{guide.decrypt}</Command>
      <h4>4. Create a fresh local database</h4>
      <p>
        Install and start{" "}
        <a href="https://www.postgresql.org/download/">
          PostgreSQL {postgresVersion}
        </a>{" "}
        with its command-line tools. If a command is missing, add the PostgreSQL{" "}
        <code>bin</code> folder to your PATH and reopen the terminal.{" "}
        {extensions.length > 0 && (
          <>Make sure the server supports {extensions.join(", ")}.</>
        )}
      </p>
      <p>{guide.safety}</p>
      <Command>{guide.create}</Command>
      <h4>5. Restore and check the tables</h4>
      <p>
        Continue only if the previous command created{" "}
        <code>{guide.database}</code> successfully.
      </p>
      <Command>{guide.restore}</Command>
      <p>List the tables, then check the expected schemas and records.</p>
      <Command>{guide.verify}</Command>
      <p>
        Delete <code>{guide.dump}</code> after the restore. Store the key
        separately from the archive and remove the local test database when
        finished.
      </p>
    </div>
  );
}
