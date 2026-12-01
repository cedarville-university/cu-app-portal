"""Run with unittest. Optional local integration uses only cu_launch_probe_test."""
import importlib.util
import os
from pathlib import Path
import time
import unittest
from unittest.mock import Mock
from urllib.parse import urlparse
from uuid import uuid4

spec = importlib.util.spec_from_file_location("probe", Path(__file__).with_name("cu_launch_diagnostics.py"))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)

def verify(*args, **kwargs):
    kwargs.setdefault("artifact_capability", {"protocol": "v1", "path": probe.PATH, "syntheticPersistence": True})
    return probe.verify_database(*args, **kwargs)

class RuntimeProbeTests(unittest.TestCase):
    def body(self, mode="CONNECTIVITY"):
        return dict(protocol="v1", appId="app", operationId=str(uuid4()), mode=mode, nonce="a" * 64, issuedAt=int(time.time() * 1000))

    def test_unauthorized_never_connects(self):
        connect = Mock()
        status, _ = verify(self.body(), "bad", env={"CU_LAUNCH_APP_ID": "app"}, connect=connect)
        self.assertEqual(status, 403)
        connect.assert_not_called()

    def test_consumption_failure_never_connects(self):
        connect = Mock()
        status, _ = verify(self.body(), "x" * 43, env={"CU_LAUNCH_APP_ID": "app"}, connect=connect, consume=Mock(side_effect=Exception("private")))
        self.assertEqual(status, 403)
        connect.assert_not_called()

    def test_connectivity_has_no_writes_and_releases_connection(self):
        connection = Mock()
        status, result = verify(self.body(), "x" * 43, env={"CU_LAUNCH_APP_ID": "app", "DATABASE_URL": "private"}, connect=Mock(return_value=connection), consume=lambda body, _: body)
        self.assertEqual(result["connectivity"], "PASSED")
        self.assertEqual(result["write"], "NOT_REQUESTED")
        connection.execute.assert_called_once_with("SELECT 1", ())
        connection.commit.assert_called_once()
        connection.close.assert_called_once()

    def test_current_artifact_disables_synthetic_before_sql(self):
        connect = Mock()
        status, _ = verify(self.body("SYNTHETIC_PERSISTENCE"), "x" * 43, env={"CU_LAUNCH_APP_ID": "app"}, connect=connect,
                           artifact_capability={"protocol": "v1", "path": probe.PATH, "syntheticPersistence": False})
        self.assertEqual(status, 409)
        connect.assert_not_called()

    def test_fastapi_rejects_anonymous_before_sql(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        app = FastAPI()
        probe.register_database_diagnostics(app)
        with TestClient(app) as client:
            result = client.post(probe.PATH, json=self.body())
            self.assertEqual(result.status_code, 403)

    @unittest.skipUnless(os.environ.get("CU_LAUNCH_PROBE_TEST_DATABASE_URL"), "Set explicit disposable local test DB")
    def test_real_committed_persistence_and_cleanup(self):
        url = os.environ["CU_LAUNCH_PROBE_TEST_DATABASE_URL"]
        target = urlparse(url)
        self.assertIn(target.hostname, ("127.0.0.1", "localhost"))
        self.assertEqual(target.path, "/cu_launch_probe_test")
        opened = []
        def connect(value):
            connection = probe._connect(value)
            opened.append(connection)
            return connection
        status, result = verify(self.body("SYNTHETIC_PERSISTENCE"), "x" * 43, env={"CU_LAUNCH_APP_ID": "app", "DATABASE_URL": url}, connect=connect, consume=lambda body, _: body)
        self.assertEqual(status, 200)
        for stage in ("connectivity", "write", "independentRead", "cleanup"):
            self.assertEqual(result[stage], "PASSED")
        self.assertEqual(len(opened), 4)
        self.assertTrue(all(connection.closed for connection in opened))
        with probe._connect(url) as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM cu_launch_diagnostics").fetchone()[0], 0)

if __name__ == "__main__": unittest.main()
