#!/usr/bin/env python3
"""Markdown のリポジトリ内リンクと見出しを検証する。製品の適合性は検証しない。"""

from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent.parent


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args], cwd=ROOT, capture_output=True, text=True, check=False,
    )


def headings(path: Path) -> set[str]:
    anchors: set[str] = set()
    counts: dict[str, int] = {}
    in_code = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("```"):
            in_code = not in_code
        if in_code or not re.match(r"^#{1,6} ", line):
            continue
        title = re.sub(r"^#+\s+", "", line).strip().lower()
        slug = re.sub(r"[^\w\- ]", "", title).replace(" ", "-")
        count = counts.get(slug, 0)
        counts[slug] = count + 1
        anchors.add(f"{slug}-{count}" if count else slug)
    return anchors


def check() -> list[str]:
    errors: list[str] = []
    listing = git("ls-files", "--cached", "--others", "--exclude-standard", "-z")
    if listing.returncode:
        errors.append("Git working treeを確認できません")
        return errors

    for name in sorted(set(listing.stdout.split("\0")) - {""}):
        path = ROOT / name
        if path.suffix != ".md" or not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        for target in re.findall(r"\]\(([^\s)]+)\)", text):
            url = urlsplit(target.strip("<>"))
            if url.scheme or url.netloc:
                continue
            destination = (path.parent / unquote(url.path)).resolve() if url.path else path
            if not destination.is_relative_to(ROOT):
                errors.append(f"{name}: repository外のlocal link: {target}")
            elif not destination.exists():
                errors.append(f"{name}: broken link: {target}")
            elif url.fragment and destination.suffix == ".md":
                if unquote(url.fragment) not in headings(destination):
                    errors.append(f"{name}: missing heading: {target}")

    return errors


if __name__ == "__main__":
    findings = check()
    for finding in findings:
        print(f"ERROR: {finding}", file=sys.stderr)
    if findings:
        raise SystemExit(1)
    print("Workspace integrity: OK (links)")
