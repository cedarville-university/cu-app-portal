"""Local PG16 only. No Azure calls. Uses a disposable cluster and a fake vault."""
import hashlib
import json
import os
import subprocess as sp
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from prepare import ROOT, PHASES, prepare, require

BUNDLE = ROOT.parents[1] / "workers/publish/dist/main.js"


def run(*args, **options):
    return sp.check_output(args, text=True, **options).strip()


def setup(folder, plan):
    def sql(statement, user="example_publisher", db="db_example"):
        return run("psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", db, "-c", statement)

    sql("CREATE ROLE example_publisher LOGIN CREATEDB CREATEROLE; GRANT pg_read_all_stats TO example_publisher;"
        "ALTER DATABASE postgres OWNER TO example_publisher; REVOKE CONNECT ON DATABASE postgres FROM PUBLIC",
        "fixture", "postgres")
    run("createdb", "-U", "example_publisher", "db_example")
    target = plan["target"]
    identity = [target[k] for k in ("appId", "resourceGroup", "server", "database")]
    marker = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()
    reader = "backup_" + marker[:32]
    sql(f"""REVOKE CONNECT ON DATABASE db_example FROM PUBLIC;
        CREATE TYPE "Example" AS ENUM ('active');
        CREATE TABLE "AppSetting" (key text primary key,value text,"createdAt" timestamp,"updatedAt" timestamp);
        CREATE TABLE _prisma_migrations (id text primary key,checksum text,migration_name text,finished_at timestamp,
            rolled_back_at timestamp,logs text,started_at timestamp,applied_steps_count integer);
        INSERT INTO _prisma_migrations(id,checksum,migration_name,finished_at)
            VALUES ('1',repeat('0',64),'00000000000000_init',now());
        CREATE ROLE {reader} NOLOGIN;
        COMMENT ON ROLE {reader} IS 'cu-launch:{marker}';
        GRANT CONNECT ON DATABASE db_example TO {reader};
        GRANT USAGE ON SCHEMA public TO {reader};
        GRANT SELECT ON ALL TABLES IN SCHEMA public TO {reader};""")
    plan.update(oid=int(sql("SELECT oid FROM pg_database WHERE datname=current_database()")), enumNames=["Example"])
    (folder / "plan.json").write_text(json.dumps(plan))
    job = dict(name="example", image="example/image@sha256:" + "a"*64, secretRef="example")
    for name in ("publisher", "observer"):
        (folder / (name + ".json")).write_text(json.dumps(job))
    (folder / "backup.json").write_text(json.dumps(dict(appId=target["appId"], id="example", status="READY",
                                                       bytes=1, snapshotAt=datetime.now(timezone.utc).isoformat())))


# Force all pg clients, including those inside the bundled worker, onto the local socket.
MOCK = """
const pg = require("module").createRequire(process.cwd()+"/mock.cjs")("pg");
const fs = require("fs");
const root = process.env.PGHOST;
const connect = pg.Client.prototype.connect;
pg.Client.prototype.connect = function(...args) {
  this.host=root; this.port=5432; this.ssl=false; this.connection.ssl=false;
  this.connectionParameters.isDomainSocket=true;
  return connect.apply(this,args);
};

globalThis.fetch = async (url,options={})=>{
  const path = new URL(url).pathname;
  const file = root+"/url";
  const legacy = path.includes("/DATABASE-URL/");
  if(options.method==="PUT") fs.writeFileSync(file, JSON.parse(options.body).value, {mode:0o600});
  if(options.method==="PATCH") fs.writeFileSync(root+"/disabled","1");
  if(path.endsWith("/versions")) {
    const id=url.split("/versions")[0]+"/"+"a".repeat(32);
    const attributes={enabled:!legacy||!fs.existsSync(root+"/disabled"),created:42};
    return Response.json({value:legacy||fs.existsSync(file)?[{id,attributes}]:[]});
  }
  return Response.json({value:fs.readFileSync(file,"utf8")});
};
"""


def exercise(folder, phase):
    prepare(folder, phase)
    request = json.loads((folder / (phase + "-request.json")).read_text())
    args = request["containers"][0]["args"]
    # The local cluster only has a Unix socket. Production checks enforce TLS.
    source = args[-1].replace("file:///app/dist/main.js", BUNDLE.as_uri())
    source = source.replace("const identity = new ManagedIdentityCredential(plan.clientId);",
                            "const identity = {getToken:async()=>({token:'local'})};")
    source = source.replace("(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())", "true")
    source = source.replace("AS dedicated,s.ssl", "AS dedicated,true AS ssl")
    if phase == "observe":
        source = source.replace("await db.connect();", """
          const u = new URL(require("fs").readFileSync(process.env.PGHOST+"/url","utf8"));
          const app = new Client({user:u.username,password:u.password,database:plan.target.database});
          await app.connect(); setTimeout(()=>app.end(),1000); await db.connect();""")
    args[-1] = source
    result = sp.run(["node", "--require", str(folder / "mock.cjs"), *args],
                    capture_output=True, text=True, timeout=30)
    rows = [json.loads(line.split(" ", 1)[1]) for line in result.stdout.splitlines() if line.startswith("PG")]
    receipt = {k: v for _, k, v in rows}
    require(result.returncode == 0 and receipt.get("complete") == phase,
            f"{phase} failed at {receipt.get('stopped', 'local runtime')}")
    (folder / (phase + "-results.json")).write_text(json.dumps(receipt))


def main():
    require(" 16." in run("postgres", "--version") and BUNDLE.is_file(), "Need PG16 and a built publishing worker")
    os.chdir(ROOT)
    with tempfile.TemporaryDirectory(prefix="cu-pg-", dir="/tmp") as temp:
        folder = Path(temp)
        data = folder / "cluster"
        os.environ.update(PGHOST=temp, PGPORT="5432", LC_ALL="C", AZURE_PUBLISH_POSTGRES_SERVER="example-postgres",
                          AZURE_PUBLISH_POSTGRES_ADMIN_USER="example_publisher", AZURE_PUBLISH_POSTGRES_ADMIN_PASSWORD="local")
        os.environ.pop("PGSERVICE", None)
        run("initdb", "-U", "fixture", "-A", "trust", "-D", data, "--no-locale", "--encoding=UTF8")
        (data / "pg_hba.conf").write_text("local all fixture trust\nlocal all example_publisher trust\nlocal all all scram-sha-256\n")
        (folder / "mock.cjs").write_text(MOCK)
        run("pg_ctl", "-D", data, "-o", f"-h '' -k {temp} -p 5432 -N 60", "-l", folder / "pg.log", "-w", "start")
        try:
            setup(folder, json.loads((ROOT / "example.json").read_text()))
            for phase in PHASES:
                exercise(folder, phase)
        finally:
            run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop")
    print("Synthetic rehearsal passed")


if __name__ == "__main__":
    main()
