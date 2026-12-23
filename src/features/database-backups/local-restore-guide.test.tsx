import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it } from "vitest";
import { LocalRestoreGuide } from "./local-restore-guide";
import { localRestoreGuide } from "./local-restore";
import { readFileSync } from "node:fs";

const id = "c1234567890";
const time = new Date("2026-12-22T22:00:00-05:00");
const guide = localRestoreGuide(id, time);

it("uses the same dated archive, key and OS commands in backup help and the plugin", () => {
  const skill = readFileSync(
    "plugins/cedarville-app-portal/skills/cedarville-app-portal-workspace/SKILL.md",
    "utf8",
  );
  const { container } = render(
    <LocalRestoreGuide
      backupId={id}
      snapshotAt={time}
      digest={"a".repeat(64)}
      postgresVersion="16"
      extensions={["plpgsql@1.0"]}
    />,
  );
  expect(guide.archive).toBe("2026-12-23-c1234567890.dump.age");
  expect(guide.decrypt).toBe(
    'age --decrypt -i "c1234567890.key.txt" -o "c1234567890.dump" "2026-12-23-c1234567890.dump.age"',
  );
  const select = screen.getByRole("combobox", { name: "Operating system" });
  expect(screen.getAllByRole("option")).toHaveLength(4);
  for (const [i, platform] of guide.platforms.entries()) {
    fireEvent.change(select, { target: { value: String(i) } });
    const view = container.textContent;
    expect(view).toContain(platform.install);
    expect(view).toContain(platform.checksum);
    expect(skill).toContain(platform.install);
    expect(skill).toContain(
      platform.checksum.replace(guide.archive, "FILE.dump.age"),
    );
    for (const command of [
      guide.decrypt,
      guide.create,
      guide.restore,
      guide.verify,
    ])
      expect(view).toContain(command);
    expect(view).toContain("a".repeat(64));
    expect(view).toContain("plpgsql@1.0");
    expect(view).toContain("Stop if the values differ");
  }
});

it("targets a fresh local database and lists tables across user schemas", () => {
  expect(guide.create).toContain("-T template0 " + guide.database);
  for (const cmd of [guide.create, guide.restore, guide.verify]) {
    expect(cmd).toContain("-h 127.0.0.1 -p 5432 -U local_user");
    expect(cmd).toContain(guide.database);
    expect(cmd).not.toMatch(/--clean|--create|dropdb|DATABASE_URL/);
  }
  expect(guide.restore).toContain(
    "--exit-on-error --single-transaction --no-owner --no-acl --no-tablespaces",
  );
  expect(guide.restore).toContain('"' + guide.dump + '"');
  expect(guide.verify).toContain("information_schema.tables");
});
