"""Turn a reviewed tar snapshot into a pinned, transportable Git repository."""
import hashlib
import io
import pathlib
import re
import subprocess
import sys
import tarfile
import tempfile

source, destination = map(pathlib.Path, sys.argv[1:])
raw = source.read_bytes()
if not re.fullmatch(r"[a-f0-9]{64}", source.stem) or hashlib.sha256(raw).hexdigest() != source.stem:
    raise SystemExit("Unapproved source")

with tempfile.TemporaryDirectory() as directory:
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=directory, text=True).strip()

    git("init", "--quiet", "--initial-branch=main")
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        for member in archive:
            path = pathlib.PurePosixPath(member.name)
            if path.is_absolute() or any(p in (".git", "..") for p in path.parts):
                raise SystemExit("Invalid source path")
            if not (member.isfile() or member.isdir()):
                raise SystemExit("Only regular files and directories are accepted")
            archive.extract(member, directory, filter="data")

    git("add", "--force", ".")
    git("-c", "user.name=Preview", "-c", "user.email=preview@localhost", "commit", "-qm", source.stem)
    git("bundle", "create", str(destination.resolve()), "main", "HEAD")
    print(git("rev-parse", "HEAD"))
