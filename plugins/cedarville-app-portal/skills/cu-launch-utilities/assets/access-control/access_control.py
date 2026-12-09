"""Server-side policy service; pass identity only from validated Entra claims.

store: async read(), transaction() async context manager yielding a transaction
with async read_for_update(), write(snapshot, expected_revision)->bool, audit(event).
The adapter must commit policy and audit together or roll both back.
"""
from datetime import datetime, timezone
import re

TENANT_ID = "81c32413-015d-4ba8-a93b-e1c28e355738"
AUDIENCES = (
    dict(alias="auth_employee", name="Employees", description="All CU employees, including student employees", id="8226eecd-aa94-4b2a-ba1b-9f5dc735b230"),
    dict(alias="auth_staff", name="Staff", description="CU staff", id="428f4827-0bac-492b-b44d-b31b4b41a3ce"),
    dict(alias="auth_faculty", name="Faculty", description="CU faculty", id="b9c12b77-70ae-48d1-b65e-5514e2b38743"),
    dict(alias="auth_student", name="Students", description="CU students", id="88b3b49d-74c8-4a9e-8aa3-c04543f085b4"),
)
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)


class AccessError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


def _unavailable(): return AccessError(503, "ACCESS_UNAVAILABLE", "Access control is temporarily unavailable.")
def _invalid(): return AccessError(400, "INVALID_POLICY", "Supply a valid access policy with at least one administrator.")
def _forbidden(): return AccessError(403, "ACCESS_DENIED", "Access denied.")
def _id(value): return value.lower() if isinstance(value, str) and _UUID.fullmatch(value) else None
def _revision(value): return type(value) is int and 1 <= value <= 9007199254740991


def validate_policy(raw):
    keys = {"schemaVersion", "tenantId", "allowedUsers", "allowedGroups", "administrators"}
    if (not isinstance(raw, dict) or set(raw) != keys or type(raw["schemaVersion"]) is not int
            or raw["schemaVersion"] != 1 or _id(raw["tenantId"]) != TENANT_ID):
        raise _invalid()
    policy = dict(schemaVersion=1, tenantId=TENANT_ID)
    for key in ("allowedUsers", "allowedGroups", "administrators"):
        if not isinstance(raw[key], list) or len(raw[key]) > 1000 or any(not _id(value) for value in raw[key]):
            raise _invalid()
        policy[key] = list(dict.fromkeys(_id(value) for value in raw[key]))
    if not policy["administrators"]: raise _invalid()
    return policy


def _principal(identity):
    if not isinstance(identity, dict) or not _id(identity.get("tenantId")) or not _id(identity.get("objectId")):
        raise AccessError(401, "SIGN_IN_REQUIRED", "Sign in with your Cedarville account.")
    actor = dict(tenantId=_id(identity["tenantId"]), objectId=_id(identity["objectId"]))
    if actor["tenantId"] != TENANT_ID: raise _forbidden()
    return actor


def _stored(raw):
    try:
        if not isinstance(raw, dict) or not _revision(raw.get("revision")): raise _invalid()
        return dict(revision=raw["revision"], policy=validate_policy(raw.get("policy")))
    except AccessError:
        raise _unavailable() from None


def _administrator(snapshot, actor):
    if actor["objectId"] not in snapshot["policy"]["administrators"]: raise _forbidden()


async def require_access(store, identity, load_group_ids):
    actor = _principal(identity)
    try:
        current = _stored(await store.read())
        if actor["objectId"] in current["policy"]["administrators"]: return dict(reason="administrator")
        if actor["objectId"] in current["policy"]["allowedUsers"]: return dict(reason="user")
        if not current["policy"]["allowedGroups"]: raise _forbidden()
        try:
            groups = await load_group_ids()
            if not isinstance(groups, list) or any(not _id(group) for group in groups): raise _unavailable()
        except AccessError as error:
            if error.status == 401: raise
            raise _unavailable() from None
        except Exception:
            raise _unavailable() from None
        if any(_id(group) in current["policy"]["allowedGroups"] for group in groups): return dict(reason="group")
        raise _forbidden()
    except AccessError: raise
    except Exception: raise _unavailable() from None


async def read_access_policy(store, identity):
    actor = _principal(identity)
    try:
        current = _stored(await store.read())
        _administrator(current, actor)
        return current
    except AccessError: raise
    except Exception: raise _unavailable() from None


async def update_access_policy(store, identity, expected_revision, candidate):
    actor = _principal(identity)
    if not _revision(expected_revision): raise _invalid()
    try:
        async with store.transaction() as tx:
            current = _stored(await tx.read_for_update())
            _administrator(current, actor)
            if current["revision"] != expected_revision:
                raise AccessError(409, "POLICY_CONFLICT", "Access changed. Reload and review before saving.")
            policy = validate_policy(candidate)
            if actor["objectId"] not in policy["administrators"]:
                raise AccessError(400, "ADMIN_LOCKOUT", "Another administrator must remove your administrator access.")
            next_state = dict(revision=current["revision"] + 1, policy=policy)
            if not _revision(next_state["revision"]) or not await tx.write(next_state, current["revision"]):
                raise AccessError(409, "POLICY_CONFLICT", "Access changed. Reload and review before saving.")
            await tx.audit(dict(event="access-policy.updated", actor=actor, revision=next_state["revision"],
                                before=current["policy"], after=policy, occurredAt=datetime.now(timezone.utc).isoformat()))
        return next_state
    except AccessError: raise
    except Exception: raise _unavailable() from None
