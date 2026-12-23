export function archiveFilename(backupId: string, snapshotAt: Date) {
  return `${snapshotAt.toISOString().slice(0, 10)}-${backupId}.dump.age`;
}

export function localRestoreGuide(backupId: string, snapshotAt: Date) {
  const archive = archiveFilename(backupId, snapshotAt);
  const key = `${backupId}.key.txt`;
  const dump = `${backupId}.dump`;
  const database = `cu_restore_${backupId.slice(-10).toLowerCase().replaceAll("-", "_")}`;
  const connection = "-h 127.0.0.1 -p 5432 -U local_user";
  return {
    archive,
    key,
    dump,
    database,
    platforms: [
      {
        name: "Windows (PowerShell)",
        install: "winget install --id FiloSottile.age",
        hint: "Reopen PowerShell after installation.",
        checksum: `(Get-FileHash -Algorithm SHA256 -LiteralPath "${archive}").Hash`,
      },
      {
        name: "macOS (Terminal)",
        install: "brew install age",
        hint: "This command uses Homebrew.",
        checksum: `shasum -a 256 "${archive}"`,
      },
      {
        name: "Linux (Ubuntu or Debian)",
        install: "sudo apt update && sudo apt install age",
        hint: "Use Ubuntu 22.04 or later, or Debian 12 or later.",
        checksum: `sha256sum "${archive}"`,
      },
      {
        name: "Linux (Fedora)",
        install: "sudo dnf install age",
        hint: "Run in a terminal.",
        checksum: `sha256sum "${archive}"`,
      },
    ],
    checkVersion: "age --version",
    decrypt: `age --decrypt -i "${key}" -o "${dump}" "${archive}"`,
    create: `createdb ${connection} -T template0 ${database}`,
    restore: `pg_restore ${connection} --exit-on-error --single-transaction --no-owner --no-acl --no-tablespaces -d ${database} "${dump}"`,
    verify: `psql ${connection} -X -d ${database} -c "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_type = 'BASE TABLE' ORDER BY 1, 2;"`,
    safety:
      "Use an isolated local PostgreSQL server with no port forwarding or external integrations. Replace local_user with a non-admin local role that can create databases. Confirm the local port and run one command at a time. Stop on any error, including an existing database. Never reuse a populated database.",
  };
}
