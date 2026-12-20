"""Record stable source pointers only. Never download release assets or use release prose."""

import json
from pathlib import Path
import re
import sys

STABLE = re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+")


def stable_history(history, releases, refs):
    tags = {}
    for line in refs.splitlines():
        oid, ref = line.split("\t")
        name = ref.removeprefix("refs/tags/").removesuffix("^{}")
        if STABLE.fullmatch(name) and re.fullmatch("[0-9a-f]{40}", oid):
            if ref.endswith("^{}") or name not in tags:
                tags[name] = oid

    seen = {}
    for line in history.splitlines():
        name, oid, number = line.split()
        if tags.get(name) != oid:
            raise ValueError("Previously recorded stable tag disappeared or moved")
        seen[name] = int(number)
    last = next(reversed(seen))
    updates = []
    for row in releases:
        tag = row["tag_name"]
        if row["draft"] or row["prerelease"] or not STABLE.fullmatch(tag):
            continue
        if tag not in tags or type(row["id"]) is not int:
            raise ValueError("Stable release is missing a source tag or ID")
        if tag in seen and seen[tag] != row["id"]:
            raise ValueError("Stable release was replaced")
        if tag == last:
            return history + "".join(reversed(updates))
        if tag not in seen:
            updates.append(f"{tag} {tags[tag]} {row['id']}\n")
    raise ValueError("Missing stable baseline in release window. Reconcile before continuing.")


if __name__ == "__main__":
    history, releases, tags = (Path(arg).read_text() for arg in sys.argv[1:])
    print(stable_history(history, json.loads(releases), tags), end="")
