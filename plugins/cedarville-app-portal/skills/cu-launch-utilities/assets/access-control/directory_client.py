"""Server-only CU Launch client. Verify the app-local administrator before lookup.

create_directory_lookup_client(url=..., audience=<dedicated resource client UUID>,
    app_id=...).lookup({kind, query, actorTenantId, actorObjectId}) is synchronous.
Use ``await asyncio.to_thread(client.lookup, payload)`` from an async route.
Production requires azure-identity; it uses ManagedIdentityCredential exclusively.
Local fixtures may inject token_provider(scope)->str and
transport(urllib.request.Request, timeout_seconds)->context-managed response with
status, headers and read(size). Never expose these seams or tokens to a browser.
"""
from __future__ import annotations

import http.client
import ipaddress
import json
import math
import queue
import re
import threading
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit
from urllib.request import Request

TENANT_ID = "81c32413-015d-4ba8-a93b-e1c28e355738"
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
_EMAIL = re.compile(r"(?!\.)(?![^@]*\.\.)[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}(?<!\.)@cedarville\.edu", re.I)
_MAX_BYTES = 65536
_DEADLINE_SECONDS = 20
_MESSAGES = {
    "DIRECTORY_INVALID_CONFIGURATION": "Directory lookup is not configured. Ask the app owner to repair its CU Launch publishing setup.",
    "DIRECTORY_INVALID_INPUT": "Enter an exact Cedarville email address or a group name prefix of 2 to 100 characters.",
    "DIRECTORY_NOT_AUTHORIZED": "Directory lookup is not authorized. Ask the app owner to check its runtime identity and CU Launch setup.",
    "DIRECTORY_NOT_FOUND": "This app is unavailable for directory lookup. Ask the app owner to check its CU Launch setup.",
    "DIRECTORY_CONFLICT": "More than one directory account matches. Ask IT to resolve the account ambiguity before trying again.",
    "DIRECTORY_RATE_LIMITED": "Too many directory lookups. Wait before trying again.",
    "DIRECTORY_INVALID_RESPONSE": "The directory returned an invalid response. Try again or contact the app owner.",
    "DIRECTORY_UNAVAILABLE": "Directory lookup is temporarily unavailable. Try again or contact the app owner.",
}


class DirectoryLookupError(Exception):
    def __init__(self, status, code, retry_after_seconds=None):
        self.status = status
        self.code = code if code in _MESSAGES else "DIRECTORY_UNAVAILABLE"
        self.message = _MESSAGES[self.code]
        self.retry_after_seconds = min(300, retry_after_seconds) if type(retry_after_seconds) is int and retry_after_seconds >= 1 else None
        super().__init__(self.message)
        # A route/log must never get a provider exception chained into this error.
        self.__suppress_context__ = True


def _uuid(value):
    return value.lower() if isinstance(value, str) and _UUID.fullmatch(value) else None


def _keys(value, expected):
    return type(value) is dict and set(value) == set(expected)


def _length(value):
    # Match JavaScript's UTF-16 string bounds in the companion client.
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def _label(value, maximum):
    return isinstance(value, str) and 1 <= _length(value) <= maximum and bool(value.strip()) and not _CONTROL.search(value)


def _configuration(url, audience, app_id, tenant_id):
    try:
        if not isinstance(url, str) or len(url) > 2048 or not isinstance(app_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,200}", app_id):
            raise ValueError()
        destination = urlsplit(url)
        host = destination.hostname or ""
        if ":" in host:
            ipaddress.IPv6Address(host)
            authority = f"[{host}]"
        else:
            if not re.fullmatch(r"[a-z0-9._-]+", host):
                raise ValueError()
            authority = host
        if destination.port is not None:
            if destination.port == 443:
                raise ValueError()  # The JS URL canonicalizer removes the default port.
            authority += f":{destination.port}"
        if (destination.scheme != "https" or not url.startswith("https://") or not destination.hostname or
                destination.username is not None or destination.password is not None or
                "?" in url or "#" in url or "\\" in url or _CONTROL.search(url) or
                destination.path != f"/api/managed-apps/{app_id}/directory" or
                destination.netloc != authority or not _uuid(tenant_id) or not _uuid(audience) or
                audience.lower() in ["00000003-0000-0000-c000-000000000000", "00000002-0000-0000-c000-000000000000"]):
            raise ValueError()
        destination.hostname.encode("ascii")
    except Exception:
        raise DirectoryLookupError(503, "DIRECTORY_INVALID_CONFIGURATION") from None


def _request(raw, tenant_id):
    if (not _keys(raw, ["kind", "query", "actorTenantId", "actorObjectId"]) or
            not _uuid(raw["actorTenantId"]) or not _uuid(raw["actorObjectId"]) or not isinstance(raw["query"], str)):
        raise DirectoryLookupError(400, "DIRECTORY_INVALID_INPUT") from None
    if _uuid(raw["actorTenantId"]) != tenant_id:
        raise DirectoryLookupError(403, "DIRECTORY_NOT_AUTHORIZED") from None
    query = raw["query"].strip()
    if (_CONTROL.search(raw["query"]) or not (
            raw["kind"] == "user" and _length(query) <= 254 and _EMAIL.fullmatch(query) or
            raw["kind"] == "group" and 2 <= _length(query) <= 100)):
        raise DirectoryLookupError(400, "DIRECTORY_INVALID_INPUT") from None
    return dict(kind=raw["kind"], query=query, actorTenantId=tenant_id, actorObjectId=_uuid(raw["actorObjectId"]))


def _response(raw, app_id, tenant_id, kind):
    def invalid():
        return DirectoryLookupError(503, "DIRECTORY_INVALID_RESPONSE")
    if (not _keys(raw, ["schemaVersion", "appId", "tenantId", "kind", "users", "groups", "hasMore"]) or
            type(raw["schemaVersion"]) is not int or raw["schemaVersion"] != 1 or raw["appId"] != app_id or
            _uuid(raw["tenantId"]) != tenant_id or raw["kind"] != kind or type(raw["hasMore"]) is not bool or
            type(raw["users"]) is not list or type(raw["groups"]) is not list or
            len(raw["users"]) > (1 if kind == "user" else 0) or len(raw["groups"]) > (25 if kind == "group" else 0) or
            kind == "user" and raw["hasMore"]):
        raise invalid() from None
    seen = set()
    def records(items, is_user):
        output = []
        for item in items:
            if (not _keys(item, ["objectId", "name", "email"] if is_user else ["objectId", "name"]) or
                    not _uuid(item["objectId"]) or not _label(item["name"], 256) or
                    is_user and (not _label(item["email"], 254) or not _EMAIL.fullmatch(item["email"])) or _uuid(item["objectId"]) in seen):
                raise invalid() from None
            object_id = _uuid(item["objectId"])
            seen.add(object_id)
            output.append(dict(objectId=object_id, name=item["name"], **({"email": item["email"]} if is_user else {})))
        return output
    return dict(schemaVersion=1, appId=app_id, tenantId=tenant_id, kind=kind,
                users=records(raw["users"], True), groups=records(raw["groups"], False), hasMore=raw["hasMore"])


def _retry_after(value):
    if not isinstance(value, str):
        return None
    try:
        seconds = int(value) if re.fullmatch(r"\d+", value) else math.ceil((parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds())
        return min(300, seconds) if seconds > 0 else None
    except (ValueError, TypeError, OverflowError):
        return None


def _http_error(response):
    codes = {401: "DIRECTORY_NOT_AUTHORIZED", 403: "DIRECTORY_NOT_AUTHORIZED", 404: "DIRECTORY_NOT_FOUND",
             409: "DIRECTORY_CONFLICT", 429: "DIRECTORY_RATE_LIMITED", 503: "DIRECTORY_UNAVAILABLE"}
    status = response.status if response.status in codes else 503
    retry = next((value for key, value in response.headers.items() if key.lower() == "retry-after"), None)
    return DirectoryLookupError(status, codes[status], _retry_after(retry) if status in [429, 503] else None)


class _HttpResponse:
    def __init__(self, connection, response):
        self.connection, self.response = connection, response
        self.status, self.headers = response.status, response.headers
    def __enter__(self):
        return self
    def __exit__(self, *_):
        try:
            self.response.close()
        finally:
            self.connection.close()
    def read(self, size):
        # read1 avoids waiting for an entire chunk when a peer trickles bytes.
        read = getattr(self.response, "read1", self.response.read)
        return read(size)
    def set_timeout(self, timeout):
        if self.connection.sock:
            self.connection.sock.settimeout(timeout)


def _transport(request, timeout):
    """Direct HTTPS only: http.client never follows Location or forwards bearer tokens."""
    destination = urlsplit(request.full_url)
    connection = http.client.HTTPSConnection(destination.hostname, port=destination.port, timeout=timeout)
    try:
        connection.request("POST", destination.path, body=request.data, headers=dict(request.header_items()))
        return _HttpResponse(connection, connection.getresponse())
    except Exception:
        connection.close()
        raise


class DirectoryLookupClient:
    def __init__(self, *, url, audience, app_id, tenant_id=TENANT_ID, token_provider=None, transport=None):
        _configuration(url, audience, app_id, tenant_id)
        if token_provider is not None and not callable(token_provider) or transport is not None and not callable(transport):
            raise DirectoryLookupError(503, "DIRECTORY_INVALID_CONFIGURATION") from None
        self._url, self._app_id, self._tenant_id = url, app_id, tenant_id.lower()
        self._scope = f"api://{audience.lower()}/.default"
        self._token_provider, self._transport = token_provider, transport or _transport
        self._credential, self._credential_lock = None, threading.Lock()

    def _token(self):
        if self._token_provider is not None:
            return self._token_provider(self._scope)
        with self._credential_lock:
            if self._credential is None:
                from azure.identity import ManagedIdentityCredential
                # No DefaultAzureCredential, CLI login, client secret or delegated fallback.
                self._credential = ManagedIdentityCredential(connection_timeout=20, read_timeout=20, retry_total=0)
        return self._credential.get_token(self._scope).token

    def lookup(self, raw):
        payload = _request(raw, self._tenant_id)
        expires = time.monotonic() + _DEADLINE_SECONDS
        completed = queue.Queue(maxsize=1)
        def remaining():
            seconds = expires - time.monotonic()
            if seconds <= 0:
                raise DirectoryLookupError(503, "DIRECTORY_UNAVAILABLE") from None
            return seconds
        def work():
            try:
                token = self._token()
                remaining()  # A late credential must never initiate another HTTP request.
                if not isinstance(token, str) or not re.fullmatch(r"[\x21-\x7e]{1,32768}", token):
                    raise DirectoryLookupError(503, "DIRECTORY_UNAVAILABLE") from None
                request = Request(self._url, data=json.dumps(payload, separators=(",", ":")).encode("utf-8"), method="POST", headers={
                    "Authorization": f"Bearer {token}", "Content-Type": "application/json", "Accept": "application/json", "Cache-Control": "no-store"})
                with self._transport(request, remaining()) as response:
                    remaining()
                    get_url = getattr(response, "geturl", None)
                    final_url = get_url() if callable(get_url) else getattr(response, "url", self._url)
                    if final_url != self._url or getattr(response, "redirected", False):
                        raise DirectoryLookupError(503, "DIRECTORY_INVALID_RESPONSE") from None
                    if response.status != 200:
                        raise _http_error(response) from None
                    chunks, size = [], 0
                    while True:
                        timeout = remaining()
                        if isinstance(response, _HttpResponse):
                            response.set_timeout(timeout)
                        chunk = response.read(min(8192, _MAX_BYTES + 1 - size))
                        remaining()
                        if not chunk:
                            break
                        size += len(chunk)
                        if size > _MAX_BYTES:
                            raise DirectoryLookupError(503, "DIRECTORY_INVALID_RESPONSE") from None
                        chunks.append(chunk)
                    try:
                        raw_result = json.loads(b"".join(chunks).decode("utf-8"))
                    except (ValueError, UnicodeError):
                        raise DirectoryLookupError(503, "DIRECTORY_INVALID_RESPONSE") from None
                    value = _response(raw_result, self._app_id, self._tenant_id, payload["kind"])
                completed.put((value, None))
            except Exception as exc:
                safe = exc if isinstance(exc, DirectoryLookupError) else DirectoryLookupError(503, "DIRECTORY_UNAVAILABLE")
                # Avoid retaining provider traceback or token-bearing stack frames.
                completed.put((None, DirectoryLookupError(safe.status, safe.code, safe.retry_after_seconds)))
        # Daemon workers bound the caller even if an injected credential/transport ignores timeouts.
        threading.Thread(target=work, daemon=True).start()
        try:
            value, error = completed.get(timeout=remaining())
        except queue.Empty:
            raise DirectoryLookupError(503, "DIRECTORY_UNAVAILABLE") from None
        if error:
            raise error from None
        return value


def create_directory_lookup_client(**options):
    return DirectoryLookupClient(**options)
