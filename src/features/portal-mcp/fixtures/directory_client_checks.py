"""Run the packaged Python client with serialized HTTP fixtures and no Azure/network access."""
from copy import deepcopy
from io import BytesIO
import importlib.util
import json
from pathlib import Path
import sys
import threading
import time
from types import ModuleType
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("directory_client", Path(sys.argv[1]) / "directory_client.py")
dc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dc)
T = "81c32413-015d-4ba8-a93b-e1c28e355738"
A = "11111111-1111-1111-1111-111111111111"
U = "22222222-2222-2222-2222-222222222222"
R = "33333333-3333-3333-3333-333333333333"
APP = "cm-managed-app"
URL = f"https://launch.example.edu/api/managed-apps/{APP}/directory"
QUERY = dict(kind="user", query="person@cedarville.edu", actorTenantId=T, actorObjectId=A)
RESULT = dict(schemaVersion=1, appId=APP, tenantId=T, kind="user", users=[dict(objectId=U, name="Person Example", email="person@cedarville.edu")], groups=[], hasMore=False)

class Response(BytesIO):
    def __init__(self, body=RESULT, status=200, headers=None):
        super().__init__(body if isinstance(body, bytes) else json.dumps(body).encode())
        self.status, self.headers = status, headers or {}

def client(body=RESULT, status=200, headers=None, **changes):
    requests, scopes = [], []
    def transport(request, timeout):
        assert 0 < timeout <= 20
        requests.append(request)
        return Response(body, status, headers)
    def token_provider(scope):
        scopes.append(scope)
        return "fixture-workload-token"
    config = dict(url=URL, audience=R, app_id=APP, token_provider=token_provider, transport=transport) | changes
    return dc.create_directory_lookup_client(**config), requests, scopes

def error(status, work, code=None):
    try: work()
    except dc.DirectoryLookupError as exc:
        assert exc.status == status, (exc.status, status)
        assert "secret" not in str(exc)
        assert exc.__suppress_context__, "provider tracebacks must not chain into safe errors"
        if code: assert exc.code == code, exc.code
        return exc
    raise AssertionError(f"Expected HTTP {status}")

c, requests, scopes = client()
assert c.lookup(QUERY) == RESULT
assert scopes == ["api://33333333-3333-3333-3333-333333333333/.default"]
assert len(requests) == 1
req = requests[0]
assert req.full_url == URL and req.method == "POST"
assert req.get_header("Authorization") == "Bearer fixture-workload-token"
assert req.get_header("Content-type") == "application/json"
assert req.get_header("Cache-control") == "no-store"
assert json.loads(req.data) == QUERY
for bad_url in [URL + "?x=y", URL + "?", URL + "#", URL + "/", URL.replace("https:", "http:"), URL.replace(APP, "foreign"), URL.replace("/api/", "/other/../api/"), URL.replace("https://", "https://user:password@")]:
    error(503, lambda: client(url=bad_url))
c, reqs, _ = client(url=URL.replace("launch.example.edu", "launch.example.edu:8443"))
assert c.lookup(QUERY) == RESULT
assert reqs[0].full_url == URL.replace("launch.example.edu", "launch.example.edu:8443")
for audience in ["https://graph.microsoft.com/.default", "00000003-0000-0000-c000-000000000000", "bad-id"]:
    error(503, lambda: client(audience=audience))
for invalid in [QUERY | dict(query="pe"), QUERY | dict(query=".person@cedarville.edu"), QUERY | dict(query="a..b@cedarville.edu"), QUERY | dict(query="person@example.edu"), QUERY | dict(actorObjectId="bad"), QUERY | dict(extra="secret"), QUERY | dict(kind="group", query="a"), QUERY | dict(kind="group", query="a" * 101), QUERY | dict(kind="group", query="IT\nsecret")]:
    c, reqs, scopes = client()
    error(400, lambda: c.lookup(invalid), "DIRECTORY_INVALID_INPUT")
    assert not reqs and not scopes
error(403, lambda: client()[0].lookup(QUERY | dict(actorTenantId=R)))
for patch_body in [dict(schemaVersion=2), dict(schemaVersion=True), dict(appId="foreign"), dict(tenantId=R), dict(kind="group"), dict(hasMore="false"), dict(hasMore=True), dict(providerToken="secret"), dict(groups=[dict(objectId=A, name="IT")]), dict(users=RESULT["users"] * 2), dict(users=[dict(objectId="bad", name="Person", email="person@cedarville.edu")]), dict(users=[dict(objectId=U, name="x" * 257, email="person@cedarville.edu")]), dict(users=[dict(objectId=U, name="Person\nsecret", email="person@cedarville.edu")])]:
    error(503, lambda: client(RESULT | patch_body)[0].lookup(QUERY), "DIRECTORY_INVALID_RESPONSE")
assert client(RESULT | dict(users=[]))[0].lookup(QUERY)["users"] == []
groups = [dict(objectId=A, name="IT"), dict(objectId=U, name="IT")]
group_result = RESULT | dict(kind="group", users=[], groups=groups, hasMore=True)
assert client(group_result)[0].lookup(QUERY | dict(kind="group", query="IT")) == group_result
for invalid_groups in [groups * 13, [groups[0], groups[0]]]:
    error(503, lambda: client(group_result | dict(groups=invalid_groups))[0].lookup(QUERY | dict(kind="group", query="IT")))
for status in [401, 403, 404, 409, 429, 503, 302, 500]:
    exc = error(status if status in [401, 403, 404, 409, 429, 503] else 503, lambda: client({"error": "secret provider token"}, status, {"Retry-After": "999999"})[0].lookup(QUERY))
    if status in [429, 503]: assert exc.retry_after_seconds == 300
def redirected_response(request, timeout):
    response = Response()
    response.geturl = lambda: "https://other.example/steal"
    return response
error(503, lambda: client(transport=redirected_response)[0].lookup(QUERY), "DIRECTORY_INVALID_RESPONSE")
for body in [b"not JSON", b" " * 65537, b"\xff"]:
    error(503, lambda: client(body)[0].lookup(QUERY))
for token in ["bad\r\ntoken", "", None]:
    error(503, lambda: client(token_provider=lambda scope: token)[0].lookup(QUERY))
def unavailable(*args, **kwargs): raise RuntimeError("secret provider token")
error(503, lambda: client(token_provider=unavailable)[0].lookup(QUERY))
error(503, lambda: client(transport=unavailable)[0].lookup(QUERY))
# Exercise the default stdlib HTTPS boundary with a fake socket-level connection.
connections = []
class Connection:
    def __init__(self, host, port=None, timeout=None):
        connections.append(self)
        self.host, self.port, self.timeout, self.closed = host, port, timeout, False
    def request(self, method, path, body=None, headers=None):
        self.sent = (method, path, body, headers)
    def getresponse(self): return Response(b"", 302, {"Location": "https://other.example/steal"})
    def close(self): self.closed = True
with patch("http.client.HTTPSConnection", Connection):
    c, _, _ = client(transport=None)
    error(503, lambda: c.lookup(QUERY))
assert len(connections) == 1 and connections[0].closed
assert connections[0].host == "launch.example.edu"
assert connections[0].sent[0:2] == ("POST", f"/api/managed-apps/{APP}/directory")
assert connections[0].sent[3]["Authorization"] == "Bearer fixture-workload-token"
# Default identity acquisition must use the system runtime identity with only the dedicated scope.
identity_module = ModuleType("azure.identity")
acquisitions = []
class ManagedIdentityCredential:
    def __init__(self, **options): acquisitions.append(options)
    def get_token(self, scope):
        acquisitions.append(scope)
        return type("Token", (), {"token": "runtime-identity-token"})()
identity_module.ManagedIdentityCredential = ManagedIdentityCredential
with patch.dict(sys.modules, {"azure.identity": identity_module}):
    c, reqs, _ = client(token_provider=None)
    assert c.lookup(QUERY) == RESULT
    assert reqs[0].get_header("Authorization") == "Bearer runtime-identity-token"
assert len(acquisitions) == 2
assert acquisitions[1] == "api://33333333-3333-3333-3333-333333333333/.default"
# A slow injected token provider cannot keep the caller waiting or start a late HTTP request.
release, finished = threading.Event(), threading.Event()
def late_token(scope):
    release.wait(1)
    finished.set()
    return "fixture-workload-token"
with patch.object(dc, "_DEADLINE_SECONDS", 0.02):
    c, reqs, _ = client(token_provider=late_token)
    started = time.monotonic()
    error(503, lambda: c.lookup(QUERY))
    assert time.monotonic() - started < 1
    release.set()
    assert finished.wait(1)
    assert not reqs
print("OK: directory client Python")
