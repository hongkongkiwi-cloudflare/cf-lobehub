"""Build a review commit from Git objects. Never check out or execute the incoming tree."""

import re
import subprocess
import sys

PIN = "cloudflare/upstream.sha"
RELEASES = "cloudflare/stable.txt"
ACTIVE = ".github/workflows"
ARCHIVE = ".github/upstream-workflows"


def git(*args, data=None):
    return subprocess.check_output(["git", *args], input=data).strip()


def sha(value):
    if not re.fullmatch("[0-9a-f]{40}", value):
        sys.exit("Expected a full commit ID")
    return value


def ancestor(base, head):
    return subprocess.run(["git", "merge-base", "--is-ancestor", base, head]).returncode == 0


def tree_with(tree, name, entry):
    # Keep raw paths (including whitespace and non-UTF-8 bytes) out of the shell.
    items = git("ls-tree", "-z", tree).split(b"\0")
    kept = [item for item in items if item and item.split(b"\t", 1)[1] != name]
    return git("mktree", "-z", data=b"\0".join([*kept, entry + b"\t" + name, b""])).decode()


def normalized(commit):
    if git("ls-tree", commit, "--", "cloudflare", ARCHIVE, ".hexybot"):
        sys.exit("Upstream now owns a reserved downstream path")
    # Mirror upstream automation as inert files, even if new workflows appear.
    items = git("ls-tree", "-z", f"{commit}:.github").split(b"\0")
    entries = [item.replace(b"\tworkflows", b"\tupstream-workflows")
               if item.endswith(b"\tworkflows") and item.count(b"\t") == 1 else item
               for item in items]
    github = git("mktree", "-z", data=b"\0".join(entries))
    tree = tree_with(commit, b".github", b"040000 tree " + github)
    return git("commit-tree", tree, "-m", "Temporary upstream snapshot").decode()


def candidate(local, base, head, releases):
    if not ancestor(base, head):
        sys.exit("Upstream history is rewritten or the fetch is too shallow")
    if git("diff", "--name-only", base, head, "--", "LICENSE*", "NOTICE*", ".gitmodules"):
        sys.exit("Review upstream license, notices or submodules before updating")
    merge = subprocess.run(
        ["git", "merge-tree", "--write-tree", "--merge-base=" + normalized(base),
         local, normalized(head)], stdout=subprocess.PIPE,
    )
    if merge.returncode:
        sys.exit("Upstream merge conflict or Git error. Resolve in a separate reviewed branch.")
    tree = sha(merge.stdout.decode().strip())
    if git("diff", "--name-only", local, tree, "--", ACTIVE, "cloudflare", ".hexybot"):
        sys.exit("Merge would modify reserved downstream files")
    pin = git("hash-object", "-w", "--stdin", data=(head + "\n").encode())
    overlay = tree_with(f"{tree}:cloudflare", b"upstream.sha", b"100644 blob " + pin)
    blob = git("hash-object", "-w", "--stdin", data=releases)
    overlay = tree_with(overlay, b"stable.txt", b"100644 blob " + blob)
    return tree_with(tree, b"cloudflare", b"040000 tree " + overlay.encode())


def prepare(local, head, previous=None):
    base = sha(git("show", f"{local}:{PIN}").decode())
    releases = sys.stdin.buffer.read()
    current = git("show", f"{local}:{RELEASES}") + b"\n"
    if not releases.startswith(current):
        sys.exit("Cannot remove recorded releases")
    if base == head and current == releases:
        return
    parent = local
    if previous and not ancestor(previous, local):
        old = sha(git("show", f"{previous}:{PIN}").decode())
        recorded = git("show", f"{previous}:{RELEASES}") + b"\n"
        if not releases.startswith(recorded) or not recorded.startswith(current):
            sys.exit("Pending release history changed")
        expected = candidate(local, base, old, recorded)
        if not ancestor(local, previous) or expected != git("rev-parse", f"{previous}^{{tree}}").decode():
            sys.exit("Review branch was edited or canary moved. Reconcile manually.")
        if not ancestor(old, head):
            sys.exit("Upstream history is rewritten or the fetch is too shallow")
        if old == head and releases == recorded:
            return
        parent = previous
    tree = candidate(local, base, head, releases)
    message = (f"⬆️ Track LobeHub canary at {head[:12]}\n\n"
               f"https://github.com/lobehub/lobehub/compare/{base}...{head}")
    print(git("commit-tree", tree, "-p", parent, "-m", message).decode())


if __name__ == "__main__":
    prepare(*(sha(arg) for arg in sys.argv[1:]))
