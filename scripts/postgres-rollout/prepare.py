"""Render one execution override locally. This program never calls Azure."""
import hashlib
import json
import re
import secrets
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PHASES = ["inspect", "cut", "observe", "retire", "confirm"]


def require(ok, message):
    if not ok:
        raise ValueError(message)


def matches(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value)


def validate(p):
    require(set(p) == set(json.loads((ROOT / "example.json").read_text())), "Unexpected plan fields")
    target = p["target"]
    require(set(target) == {"resourceGroup", "appId", "database", "server"}, "Target fields")
    for key in ["appId", "resourceGroup"]:
        require(matches(r"[A-Za-z0-9_.-]{1,128}", target[key]), key)
    require(matches(r"db_[a-z0-9_]{1,60}", target["database"]), "Database")
    require(matches(r"[a-z0-9][a-z0-9-]{1,62}", target["server"]), "Server")
    require(matches(r"[a-z][a-z0-9-]{2,23}", p["vault"]), "Vault")
    require(matches(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", p["clientId"]), "Identity")
    require(matches(r"[a-zA-Z_][a-zA-Z0-9_]{0,62}", p["admin"]), "Publisher")
    for key in ["oid", "columnCount", "peerCount", "maxConnections"]:
        require(type(p[key]) is int and p[key] > 0, key)
    for key in ["tables", "enumNames"]:
        names = p[key]
        require(isinstance(names, list) and names == sorted(set(names)), "Use sorted unique names")
        for name in names:
            require(matches(r"[A-Za-z_][A-Za-z0-9_]{0,62}", name), "Unsupported identifier")
    require({"AppSetting", "_prisma_migrations"} <= set(p["tables"]), "Requires standard Prisma tables")
    ledger = p["ledger"]
    require(ledger and len({n for n, _ in ledger}) == len(ledger), "Migration list")
    for name, digest in ledger:
        require(matches(r"[A-Za-z0-9_-]+", name) and matches(r"[a-f0-9]{64}", digest), "Migration")


def prepare(folder, phase):
    def read(name):
        return json.loads((folder / (name + ".json")).read_text())

    plan = read("plan")
    validate(plan)
    plan_hash = hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest()
    previous = {}
    for step in PHASES[:PHASES.index(phase)]:
        receipt = read(step + "-results")
        require(receipt["plan"] == plan_hash and receipt["complete"] == step, "Check " + step)
        previous[step] = receipt
    expected = {}
    if previous:
        first = previous["inspect"]
        expected = {"peerHash": first["peerAcl"]["hash"], "versionHash": first["versions"]["versionHash"]}
        require(all(matches(r"[a-f0-9]{64}", x) for x in expected.values()), "Invalid fingerprints")
    if phase == "cut":
        b = read("backup")
        snapshot = datetime.fromisoformat(b["snapshotAt"].replace("Z", "+00:00"))
        age = (datetime.now(timezone.utc) - snapshot).total_seconds()
        require(b["appId"] == plan["target"]["appId"] and b["id"] and b["status"] == "READY"
                and b["bytes"] > 0 and 0 <= age < 1200, "Check fresh backup")
    if "observe" in previous:
        rows = previous["observe"]["sessions"]
        require(rows and all(x["dedicated"] and x["ssl"] for x in rows), "Startup not verified")

    observing = phase == "observe"
    job = read("observer" if observing else "publisher")
    for key in ["name", "secretRef"]:
        require(matches(r"[a-z][a-z0-9-]{0,62}", job[key]), key)
    require(matches(r"[a-z0-9./_-]+@sha256:[a-f0-9]{64}", job["image"]), "Pin reviewed image")
    tag = "PG" + secrets.token_hex(12)
    variables = dict(mode=phase, tag=tag, plan=plan, planHash=plan_hash, expected=expected)
    source = "".join("const " + k + "=" + json.dumps(v) + ";\n" for k, v in variables.items())
    source += (ROOT / ("observer.cjs" if observing else "worker.mjs")).read_text()
    require("$(" not in source and len(source.encode()) < 30000, "Check override size and syntax")
    prefix = "AZURE_PUBLISH_POSTGRES_"
    env = [dict(name="PGPASSWORD" if observing else prefix + "ADMIN_PASSWORD", secretRef=job["secretRef"])]
    if not observing:
        env += [dict(name=prefix + "ADMIN_USER", value=plan["admin"]),
                dict(name=prefix + "SERVER", value=plan["target"]["server"])]
    container = dict(name=job["name"], image=job["image"], resources={"cpu": 0.5, "memory": "1Gi"},
                     command=["/usr/local/bin/node"], env=env,
                     args=["--no-warnings", "--input-type=commonjs" if observing else "--input-type=module",
                           "-e", source])
    body = json.dumps(dict(containers=[container], initContainers=[]), separators=(",", ":"))
    with (folder / (phase + "-request.json")).open("x") as out:
        out.write(body)
    print(phase, tag, hashlib.sha256(body.encode()).hexdigest())


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[2] not in PHASES:
        raise SystemExit("Usage: python3 prepare.py PRIVATE_DIR " + "|".join(PHASES))
    prepare(Path(sys.argv[1]), sys.argv[2])
