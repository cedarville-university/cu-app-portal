"""Offline regression check for the built worker's scanner, including its default ignore behavior."""
import os
import subprocess
import sys
import tempfile
import shutil
import unittest
from pathlib import Path
from unittest.mock import patch

scanner = Path(os.getenv("CU_SECURITY_SCANNER_DIR", "/opt/cu-security"))
sys.path.insert(0, str(scanner))
from scan import scan_tree, run_semgrep, summarized_matches


class WorkerScannerTest(unittest.TestCase):
    def test_match_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            def receipt(text, line):
                (root / "file.py").write_text(text)
                match = {"path": "file.py", "check_id": "example",
                         "extra": {"severity": "warning", "fingerprint": "requires login"},
                         "start": {"line": line}}
                return list(summarized_matches([match, match], root, ["file.py"]))
            first, duplicate = receipt("example(value)", 1)
            self.assertNotIn("value", str(first))
            self.assertNotEqual(first["fingerprint"], duplicate["fingerprint"])
            self.assertEqual(first["fingerprint"], receipt("\nexample(value)", 2)[0]["fingerprint"])
            self.assertNotEqual(first["fingerprint"], receipt("example(other)", 1)[0]["fingerprint"])

    def test_regular_blobs_and_test_directories_at_the_selected_commit(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            (repo / "test").mkdir()
            (repo / "app.py").write_text("import hashlib\nchecksum = hashlib.md5(b'fixture')\n")
            (repo / "test" / "sample.test.js").write_text("const example = 5;\n")
            (repo / "title.ts").write_text("export const title: string = 'Example';\n")
            (repo / "link.ts").symlink_to("app.py")
            subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
            subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                            "commit", "-qm", "fixture"], check=True)
            sha = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"]).decode().strip()
            (repo / "untracked.ts").write_text("const unused = 1;\n")
            result = scan_tree(repo, sha, root, scanner / "rules", str(scanner / "venv/bin/semgrep"))
            self.assertTrue(result["complete"])
            self.assertEqual(result["scannedFiles"], 3)
            self.assertEqual([(f["file"], f["line"], f["rule"]) for f in result["findings"]],
                             [("app.py", 2, "insecure-hash-algorithm-md5")])

    def test_parser_warning_preserves_findings_and_reports_incomplete_coverage(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            (repo / "sample.ts").write_text(
                "const unique = [1,2];\nfor (let offset = 0; offset < unique.length; offset++) { eval(input); }\n")
            (repo / "app.py").write_text("import hashlib\nchecksum = hashlib.md5(b'fixture')\n")
            subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
            subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                            "commit", "-qm", "fixture"], check=True)
            sha = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"]).decode().strip()
            result = scan_tree(repo, sha, root, scanner / "rules", str(scanner / "venv/bin/semgrep"))
            self.assertFalse(result["complete"])
            self.assertEqual(result["scannedFiles"], 2)
            self.assertEqual(result["scanErrors"], 1)
            self.assertEqual(result["coverageWarnings"], [{"file": "sample.ts", "line": 2, "kind": "parse"}])
            self.assertTrue(any(f["file"] == "app.py" for f in result["findings"]))

    def test_execution_errors_still_fail_the_scan(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            (repo / "app.py").write_text("x = 1\n")
            subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
            subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                            "commit", "-qm", "fixture"], check=True)
            sha = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"]).decode().strip()
            import json
            response = subprocess.CompletedProcess([], 0, stdout=json.dumps({
                "paths": {"scanned": ["app.py"]}, "version": "1.186.0", "results": [],
                "errors": [{"code": 2, "level": "error", "type": "InvalidRule", "path": "app.py"}],
            }).encode())
            original_run = run_semgrep
            def run(*args, **kwargs):
                return response
            with patch("scan.run_semgrep", side_effect=run):
                with self.assertRaisesRegex(ValueError, "Semgrep execution error"):
                    scan_tree(repo, sha, root, scanner / "rules", str(scanner / "venv/bin/semgrep"))
            shutil.rmtree(root / "source")
            response.stdout = json.dumps({
                "paths": {"scanned": ["app.py"]}, "version": "1.186.0", "results": [],
                "errors": [{"code": 2, "level": "warn", "type": "Other syntax error", "path": "app.py"}],
            }).encode()
            with patch("scan.run_semgrep", side_effect=run):
                partial = scan_tree(repo, sha, root, scanner / "rules", str(scanner / "venv/bin/semgrep"))
            self.assertFalse(partial["complete"])
            self.assertEqual(partial["coverageWarnings"], [{"file": "app.py", "line": 1, "kind": "parse"}])
            shutil.rmtree(root / "source")
            def timed_out(*args, **kwargs):
                raise subprocess.TimeoutExpired(args[0], 45)
            with patch("scan.run_semgrep", side_effect=timed_out):
                partial = scan_tree(repo, sha, root, scanner / "rules", str(scanner / "venv/bin/semgrep"))
            self.assertFalse(partial["complete"])
            self.assertEqual(partial["skippedFiles"], 1)
            self.assertEqual(partial["coverageWarnings"], [{"file": "app.py", "line": 1, "kind": "timeout"}])

    def test_timed_out_batch_keeps_findings_from_the_next_batch(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            for number in range(65):
                (repo / f"sample{number:02d}.py").write_text("import hashlib\nchecksum = hashlib.md5(b'fixture')\n")
            subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
            subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                            "commit", "-qm", "fixture"], check=True)
            sha = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"]).decode().strip()
            original_run = run_semgrep
            calls = 0
            def run(*args, **kwargs):
                nonlocal calls
                calls += 1
                if calls == 1:
                    raise subprocess.TimeoutExpired(args[0], 45)
                return original_run(*args, **kwargs)
            with patch("scan.run_semgrep", side_effect=run):
                result = scan_tree(repo, sha, root, scanner / "rules", str(scanner / "venv/bin/semgrep"))
            self.assertEqual(calls, 2)
            self.assertFalse(result["complete"])
            self.assertEqual(result["skippedFiles"], 64)
            self.assertEqual(result["scannedFiles"], 1)
            self.assertEqual([f["file"] for f in result["findings"]], ["sample64.py"])
            self.assertEqual(len(result["coverageWarnings"]), 64)

    def test_batch_timeout_stops_forked_workers(self):
        import time
        with tempfile.TemporaryDirectory() as temp:
            heartbeat = Path(temp) / "heartbeat"
            child = ("import time;from pathlib import Path;p=Path(" + repr(str(heartbeat)) +
                     ");\nfor n in range(200): p.write_text(str(n));time.sleep(.01)")
            parent = "import subprocess,time;subprocess.Popen([" + repr(sys.executable) + ", '-c', " + repr(child) + "]);time.sleep(60)"
            with self.assertRaises(subprocess.TimeoutExpired):
                run_semgrep([sys.executable, "-c", parent], cwd=temp, env=os.environ.copy(), timeout=.4)
            self.assertTrue(heartbeat.exists())
            value = heartbeat.read_text()
            time.sleep(.15)
            self.assertEqual(heartbeat.read_text(), value)


if __name__ == "__main__":
    unittest.main()
