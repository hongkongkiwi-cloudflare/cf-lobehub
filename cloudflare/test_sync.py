"""Exercise the downstream importer with two synthetic Git histories."""

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("sync.py").resolve()
PIN = "cloudflare/upstream.sha"
RELEASES = "cloudflare/stable.txt"
HISTORY = f"v1.0.0 {'1' * 40} 1\n"


class SyncTest(unittest.TestCase):
    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True).strip()

    def commit(self, changes):
        for name, text in changes.items():
            path = self.repo / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text(text)
        self.git("add", "-A")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        self.git("init", "-q", "--object-format=sha1", "-b", "source")
        self.git("config", "core.hooksPath", "/dev/null")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.com")
        self.base = self.commit({
            "app": "old", "db": "postgres", "LICENSE": "terms",
            ".github/workflows/release.yml": "old release",
        })
        self.git("switch", "-qc", "canary")
        self.git("mv", ".github/workflows", ".github/upstream-workflows")
        self.local = self.commit({
            RELEASES: HISTORY, PIN: self.base + "\n", "db": "adapter", "cloudflare/worker": "local",
            ".github/workflows/sync.yml": "trusted",
        })
        self.git("switch", "-q", "source")

    def run_sync(self, head, previous=None, error=None, releases=HISTORY):
        args = [sys.executable, str(SCRIPT), self.local, head]
        if previous:
            args.append(previous)
        result = subprocess.run(args, cwd=self.repo, text=True, input=releases, capture_output=True)
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def test_no_change(self):
        self.assertEqual(self.run_sync(self.base), "")

    def test_preserves_overlay_and_archives_workflows(self):
        head = self.commit({
            "app": "new", ".github/workflows/release.yml": "fresh",
            ".github/workflows/sync.yml": "untrusted", ".github/workflows/new.yml": "upload",
        })
        result = self.run_sync(head)
        for path, value in {
            "app": "new", "db": "adapter", "cloudflare/worker": "local", PIN: head,
            ".github/workflows/sync.yml": "trusted",
            ".github/upstream-workflows/release.yml": "fresh",
            ".github/upstream-workflows/sync.yml": "untrusted",
        }.items():
            self.assertEqual(self.git("show", f"{result}:{path}"), value)
        self.assertEqual(self.git("diff", "--name-only", self.local, result, "--",
                                  ".github/workflows"), "")
        self.assertEqual(self.git("rev-parse", "HEAD"), head)
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual(self.run_sync(head, result), "")
        newer = self.commit({"feature": "next"})
        updated = self.run_sync(newer, result)
        self.assertEqual(self.git("rev-parse", f"{updated}^"), result)
        self.assertEqual(self.git("show", f"{updated}:{PIN}"), newer)
        self.run_sync(head, updated, error="rewritten")
        self.local = updated
        self.assertEqual(self.run_sync(newer), "")
        self.assertTrue(self.run_sync(self.commit({"feature": "latest"}), updated))

    def test_stable_release_without_canary_change(self):
        history = HISTORY + f"v1.0.1 {'2' * 40} 2\n"
        result = self.run_sync(self.base, releases=history)
        self.assertEqual(self.git("show", f"{result}:{RELEASES}"), history.strip())
        self.assertEqual(self.run_sync(self.base, result, releases=history), "")
        head = self.commit({"app": "new"})
        self.run_sync(head, result, error="release")
        self.assertTrue(self.run_sync(head, result, releases=history))

    def test_rejects_edited_branch(self):
        head = self.commit({"app": "new"})
        previous = self.run_sync(head)
        newer = self.commit({"feature": "next"})
        self.git("switch", "--detach", "-q", previous)
        edited = self.commit({"mine": "keep"})
        self.run_sync(newer, edited, error="edited")

    def test_conflict_and_sensitive_paths(self):
        for path, reason in [("db", "conflict"), ("cloudflare/worker", "reserved"),
                             ("LICENSE", "license"), (".github/upstream-workflows/x", "reserved")]:
            with self.subTest(path=path):
                self.git("switch", "--detach", "-q", self.base)
                self.run_sync(self.commit({path: "changed"}), error=reason)

    def test_rewritten_history(self):
        self.git("switch", "-q", "--orphan", "unrelated")
        self.run_sync(self.commit({"app": "other"}), error="rewritten")


if __name__ == "__main__":
    unittest.main()
