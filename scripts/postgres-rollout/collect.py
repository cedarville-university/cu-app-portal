"""Read the status and tagged verification records of an existing execution."""
import json
import re
import subprocess
import sys
import time
from pathlib import Path

from prepare import PHASES, require


def az(*args):
    return json.loads(subprocess.check_output(["az", *args, "--only-show-errors", "-o", "json"]))


def collect(folder, phase, execution, workspace):
    require(re.fullmatch(r"/subscriptions/[0-9a-fA-F-]+/resourceGroups/[\w.-]+/providers/"
                         r"Microsoft.App/jobs/[\w-]+/executions/[\w-]+", execution), "Execution ID")
    require(re.fullmatch(r"[0-9a-fA-F-]{36}", workspace), "Workspace ID")
    request = json.loads((folder / (phase + "-request.json")).read_text())
    container, = request["containers"]
    source = container["args"][-1]
    tag = re.search(r'^\s*const tag="(PG[a-f0-9]{24})";', source, re.M)[1]
    fingerprint = re.search(r'^const planHash="([a-f0-9]{64})";', source, re.M)[1]
    for _ in range(75):
        state = az("rest", "--method", "get", "--url", "https://management.azure.com" + execution
                   + "?api-version=2025-07-01", "--query", "properties.{status:status,"
                   "image:template.containers[0].image,command:template.containers[0].command}")
        if state["status"] in ("Succeeded", "Failed", "Stopped"):
            break
        time.sleep(5)
    require(state["status"] == "Succeeded" and state["image"] == container["image"]
            and state["command"] == container["command"], "Check status/image/command. Do not replay.")
    query = (f"ContainerAppConsoleLogs_CL | where TimeGenerated > ago(1h) and Log_s startswith '{tag} ' "
             f"| project payload=substring(Log_s,{len(tag)+1})")
    for _ in range(20):
        rows = az("monitor", "log-analytics", "query", "-w", workspace,
                  "--analytics-query", query, "--timespan", "PT1H")
        lines = sorted(json.loads(row["payload"]) for row in rows)
        if (lines and lines[-1][1] in ("complete", "stopped")
                and [x[0] for x in lines] == list(range(1, len(lines) + 1))):
            data = {key: value for _, key, value in lines}
            require(data.get("complete") == phase and data["plan"] == fingerprint
                    and "stopped" not in data, "Incomplete verification. Inspect tagged logs.")
            with (folder / (phase + "-results.json")).open("x") as out:
                json.dump(data, out, indent=2)
            print(phase, "verified")
            return
        time.sleep(6)
    raise SystemExit("Missing tagged logs. Recheck the same execution. Do not start it again.")


if __name__ == "__main__":
    if len(sys.argv) != 5 or sys.argv[2] not in PHASES:
        raise SystemExit("Usage: python3 collect.py PRIVATE_DIR PHASE EXECUTION_RESOURCE_ID WORKSPACE_GUID")
    collect(Path(sys.argv[1]), *sys.argv[2:])
