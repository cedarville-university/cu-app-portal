"""Version 1: fixed commands, one-use CU Launch capability, no raw exceptions."""
import json
import os
import re
import secrets
import time
from pathlib import Path

PATH = "/api/cu-launch/diagnostics/database"
CONSUME = "https://launch.cedarville.edu/api/cu-launch/diagnostics/consume"
KEYS = {"protocol", "appId", "operationId", "mode", "nonce", "issuedAt"}

def _valid(body, app_id):
    return (isinstance(body, dict) and set(body) == KEYS and body.get("protocol") == "v1"
            and body.get("appId") == app_id and isinstance(body.get("issuedAt"), int)
            and -5000 <= time.time() * 1000 - body["issuedAt"] <= 60000
            and body.get("mode") in ("CONNECTIVITY", "SYNTHETIC_PERSISTENCE")
            and isinstance(body.get("operationId"), str) and re.fullmatch(r"[a-fA-F0-9-]{36}", body["operationId"])
            and isinstance(body.get("nonce"), str) and re.fullmatch(r"[a-f0-9]{64}", body["nonce"]))

def _consume(body, capability):
    import httpx
    with httpx.Client(timeout=5, follow_redirects=False, trust_env=False) as client:
        with client.stream("POST", CONSUME, json=body, headers={"x-cu-launch-capability": capability}) as response:
            if response.status_code != 200 or response.headers.get("content-type", "").split(";")[0] != "application/json":
                raise ValueError("Denied")
            raw = b""
            for chunk in response.iter_bytes():
                raw += chunk
                if len(raw) > 2048: raise ValueError("Denied")
            return json.loads(raw)

def _connect(url):
    import psycopg
    return psycopg.connect(url, connect_timeout=3, options="-c statement_timeout=3000")

def verify_database(body, capability, env=None, consume=_consume, connect=_connect, artifact_capability=None):
    env = os.environ if env is None else env
    try:
        if not env.get("CU_LAUNCH_APP_ID") or not _valid(body, env["CU_LAUNCH_APP_ID"]) or not isinstance(capability, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", capability):
            return 403, {"error": "Denied"}
        if artifact_capability is None:
            try: artifact_capability = json.loads(Path(__file__).with_name("app-portal").joinpath("deployment-manifest.json").read_text())["diagnostics"]["database"]
            except Exception: artifact_capability = {}
        if (artifact_capability.get("protocol") != "v1" or artifact_capability.get("path") != PATH or not isinstance(artifact_capability.get("syntheticPersistence"), bool)
                or body["mode"] == "SYNTHETIC_PERSISTENCE" and not artifact_capability["syntheticPersistence"]):
            return 409, {"error": "UNSUPPORTED"}
        accepted = consume(body, capability)
        if not _valid(accepted, env["CU_LAUNCH_APP_ID"]) or accepted != body:
            return 403, {"error": "Denied"}
    except Exception:
        return 403, {"error": "Denied"}
    deployment = env.get("WEBSITE_DEPLOYMENT_ID", "")
    result = dict(body, connectivity="UNKNOWN", write="NOT_REQUESTED", independentRead="NOT_REQUESTED", cleanup="NOT_REQUESTED",
                  applicationWorkflows="UNVERIFIED", runtimeDeploymentId=deployment if re.fullmatch(r"[A-Za-z0-9_-]{1,100}", deployment) else None)
    url = env.get("DATABASE_URL", "")
    if not url or url.startswith("@Microsoft.KeyVault("):
        result["connectivity"] = "NOT_CONFIGURED"
        return 200, result
    def query(sql, args=(), read=False):
        connection = connect(url)
        try:
            cursor = connection.execute(sql, args)
            rows = cursor.fetchall() if read else None
            connection.commit()
            return rows
        finally:
            connection.close()
    try:
        query("SELECT 1")
        result["connectivity"] = "PASSED"
    except Exception:
        return 200, result
    if body["mode"] == "CONNECTIVITY": return 200, result
    value = secrets.token_hex(32)
    try:
        query("INSERT INTO cu_launch_diagnostics (operation_id, value, expires_at) VALUES (%s::uuid, %s, now() + interval '1 hour')", (body["operationId"], value))
        result["write"] = "PASSED"
    except Exception as error:
        result["write"] = {"42P01": "MIGRATION_REQUIRED", "42501": "WRITE_DENIED"}.get(getattr(error, "sqlstate", None), "UNKNOWN")
    if result["write"] == "PASSED":
        try:
            rows = query("SELECT value FROM cu_launch_diagnostics WHERE operation_id = %s::uuid", (body["operationId"],), True)
            result["independentRead"] = "PASSED" if rows == [(value,)] else "FAILED"
        except Exception:
            result["independentRead"] = "UNKNOWN"
    try:
        query("DELETE FROM cu_launch_diagnostics WHERE operation_id = %s::uuid", (body["operationId"],))
        result["cleanup"] = "PASSED"
    except Exception:
        result["cleanup"] = "FAILED"
    return 200, result

def cleanup_expired_diagnostics(url):
    connection = _connect(url)
    try:
        connection.execute("DELETE FROM cu_launch_diagnostics WHERE operation_id IN (SELECT operation_id FROM cu_launch_diagnostics WHERE expires_at < now() ORDER BY expires_at LIMIT 100)")
        connection.commit()
    finally:
        connection.close()

def register_database_diagnostics(app):
    from fastapi import Request
    from starlette.concurrency import run_in_threadpool
    from starlette.responses import JSONResponse
    import asyncio
    async def probe(request: Request):
        try:
            if request.headers.get("content-type", "").split(";")[0] != "application/json": raise ValueError("Denied")
            raw = b""
            async with asyncio.timeout(5):
                async for chunk in request.stream():
                    raw += chunk
                    if len(raw) > 2048: raise ValueError("Denied")
            body = json.loads(raw)
            status, result = await run_in_threadpool(verify_database, body, request.headers.get("x-cu-launch-capability"))
            return JSONResponse(result, status_code=status, headers={"Cache-Control": "no-store"})
        except Exception:
            return JSONResponse({"error": "Denied"}, status_code=403)
    app.add_api_route(PATH, probe, methods=["POST"], include_in_schema=False)
