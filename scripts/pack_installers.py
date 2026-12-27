#!/usr/bin/env python3
"""Deterministically pack commhub/ and decky-commhub/ into standalone installers
and verify SHA-256 round-trip integrity of every embedded file."""

import base64
import hashlib
import io
import os
import sys
import tarfile
import textwrap

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def pack_installer(script_name: str, src_dir_name: str, marker: str, skip_dirs: set[str]) -> None:
    script_path = os.path.join(BASE, script_name)
    src_dir = os.path.join(BASE, src_dir_name)

    with open(script_path, "r", encoding="utf-8") as f:
        lines = f.readlines()

    marker_indices = [i for i, ln in enumerate(lines) if ln.rstrip("\n") == marker]
    if len(marker_indices) != 1:
        raise RuntimeError(f"{script_name}: expected 1 exact marker line {marker!r}, found {marker_indices}")
    header_lines = lines[: marker_indices[0] + 1]

    files: list[tuple[str, str]] = []
    for root, dirs, fnames in os.walk(src_dir):
        dirs[:] = sorted(d for d in dirs if d not in skip_dirs)
        for fn in sorted(fnames):
            if fn.endswith(".pyc"):
                continue
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, src_dir).replace(os.sep, "/")
            files.append((rel, full))

    buf = io.BytesIO()
    expected: dict[str, str] = {}
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tf:
        for rel, full in files:
            with open(full, "rb") as fh:
                data = fh.read()
            expected[rel] = sha256_bytes(data)
            info = tarfile.TarInfo(name=rel)
            info.size = len(data)
            st = os.stat(full)
            info.mode = st.st_mode & 0o777
            info.mtime = 0
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            tf.addfile(info, io.BytesIO(data))

    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    wrapped = [f"# {chunk}\n" for chunk in textwrap.wrap(b64, 76)]

    with open(script_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("".join(header_lines) + "".join(wrapped))
    os.chmod(script_path, 0o755)

    # Round-trip SHA-256 verification using exact marker match
    with open(script_path, "r", encoding="utf-8") as f:
        verify_lines = f.readlines()
    v_idx = [i for i, ln in enumerate(verify_lines) if ln.rstrip("\n") == marker]
    if len(v_idx) != 1:
        raise RuntimeError(f"{script_name}: marker damaged after repack")
    b64_back = "".join(ln[2:].rstrip("\n") for ln in verify_lines[v_idx[0] + 1 :])
    got: dict[str, str] = {}
    with tarfile.open(fileobj=io.BytesIO(base64.b64decode(b64_back)), mode="r:gz") as tf:
        for member in tf.getmembers():
            if member.isfile():
                extracted = tf.extractfile(member)
                got[member.name] = sha256_bytes(extracted.read() if extracted else b"")

    if got != expected:
        raise RuntimeError(f"{script_name}: SHA-256 mismatch after round-trip!")

    size = os.path.getsize(script_path)
    print(f"OK {script_name}: {len(expected)} files, {size} bytes, SHA-256 round-trip verified")


def main() -> int:
    pack_installer("install_commhub.sh", "commhub", "# __COMMHUB_ARCHIVE_BELOW__", {"node_modules", ".git"})
    pack_installer(
        "install_decky_commhub.sh",
        "decky-commhub",
        "# __DECKY_COMMHUB_ARCHIVE_BELOW__",
        {"node_modules", "dist", "__pycache__", ".git"},
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
