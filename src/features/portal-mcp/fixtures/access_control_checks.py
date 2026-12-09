"""Exercise the packaged Python implementation, including rollback/concurrency."""
import asyncio
from contextlib import asynccontextmanager
from copy import deepcopy
import importlib.util
from pathlib import Path
import sys

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("access_control", Path(sys.argv[1]) / "access_control.py")
ac = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ac)
T = "81c32413-015d-4ba8-a93b-e1c28e355738"
A = "11111111-1111-1111-1111-111111111111"
U = "22222222-2222-2222-2222-222222222222"
B = "33333333-3333-3333-3333-333333333333"
G = "8226eecd-aa94-4b2a-ba1b-9f5dc735b230"

def policy(**changes):
    return dict(schemaVersion=1, tenantId=T, allowedUsers=[], allowedGroups=[], administrators=[A]) | changes

def identity(oid=U):
    return dict(tenantId=T, objectId=oid)

class Store:
    def __init__(self, value=None, fail_audit=False):
        self.state = dict(revision=1, policy=value or policy())
        self.events = []
        self.lock = asyncio.Lock()
        self.fail_audit = fail_audit
    async def read(self): return deepcopy(self.state)
    async def read_for_update(self): return await self.read()
    async def write(self, next_state, expected):
        if self.state["revision"] != expected: return False
        self.state = deepcopy(next_state)
        return True
    async def audit(self, event):
        if self.fail_audit: raise RuntimeError("secret database details")
        self.events.append(event)
    @asynccontextmanager
    async def transaction(self):
        async with self.lock:
            before, count = deepcopy(self.state), len(self.events)
            try: yield self
            except Exception:
                self.state = before
                del self.events[count:]
                raise

async def expect_error(status, call):
    try: await call
    except ac.AccessError as error:
        assert error.status == status, (error.status, status)
        assert "secret" not in str(error)
    else: raise AssertionError(f"Expected HTTP {status}")

async def groups(): return [G.upper()]
async def fail_groups(): raise RuntimeError("secret token")
async def expired_groups(): raise ac.AccessError(401, "SIGN_IN_REQUIRED", "Sign in again.")

async def main():
    assert [g["alias"] for g in ac.AUDIENCES] == ["auth_employee", "auth_staff", "auth_faculty", "auth_student"]
    assert [g["id"] for g in ac.AUDIENCES] == [G, "428f4827-0bac-492b-b44d-b31b4b41a3ce", "b9c12b77-70ae-48d1-b65e-5514e2b38743", "88b3b49d-74c8-4a9e-8aa3-c04543f085b4"]
    for malformed in [None, {}, {"email": "admin@cedarville.edu"}, dict(tenantId=T, objectId="bad")]:
        await expect_error(401, ac.require_access(Store(), malformed, groups))
    await expect_error(403, ac.require_access(Store(), dict(tenantId=B, objectId=A), groups))
    await expect_error(403, ac.require_access(Store(), identity() | {"email": "admin@cedarville.edu", "admin": True}, groups))
    assert (await ac.require_access(Store(), identity(A), fail_groups))["reason"] == "administrator"
    assert (await ac.require_access(Store(policy(allowedUsers=[U])), identity(), fail_groups))["reason"] == "user"
    assert (await ac.require_access(Store(policy(allowedGroups=[G])), identity(), groups))["reason"] == "group"
    await expect_error(503, ac.require_access(Store(policy(allowedGroups=[G])), identity(), fail_groups))
    await expect_error(401, ac.require_access(Store(policy(allowedGroups=[G])), identity(), expired_groups))
    for invalid in [policy(administrators=[]), policy(allowedUsers=["user@cedarville.edu"]), policy(schemaVersion=2)]:
        await expect_error(503, ac.require_access(Store(invalid), identity(A), groups))
    await expect_error(403, ac.read_access_policy(Store(), identity()))
    for invalid in [policy(administrators=[]), policy(administrators=[B]), policy(tenantId=U), policy(allowedGroups=["auth_staff"]), policy(bypass=True)]:
        await expect_error(400, ac.update_access_policy(Store(), identity(A), 1, invalid))
    data = Store()
    await ac.update_access_policy(data, identity(A), 1, policy(allowedUsers=[U]))
    assert data.state["revision"] == 2 and len(data.events) == 1
    assert data.events[0]["actor"] == identity(A)
    await expect_error(409, ac.update_access_policy(data, identity(A), 1, policy()))
    broken = Store(fail_audit=True)
    await expect_error(503, ac.update_access_policy(broken, identity(A), 1, policy(allowedUsers=[U])))
    assert broken.state == dict(revision=1, policy=policy())
    data = Store(policy(administrators=[A, B]))
    results = await asyncio.gather(ac.update_access_policy(data, identity(A), 1, policy()), ac.update_access_policy(data, identity(B), 1, policy(administrators=[B])), return_exceptions=True)
    assert len([x for x in results if isinstance(x, dict)]) == 1
    await expect_error(403, ac.update_access_policy(data, identity(B), 2, policy(administrators=[B])))
    print("OK: access control Python")

asyncio.run(main())
