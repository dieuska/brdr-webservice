"""Version and build information of the brdr-webservice.

The release version comes from the repository's VERSION file (copied next to the
service in the Docker image). The git commit and build date are passed in at build
time via BRDR_GIT_COMMIT / BRDR_BUILD_DATE, with a git lookup as local fallback.
"""

import os
import platform
import subprocess
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

_SERVICE_DIR = Path(__file__).resolve().parent
_VERSION_FILE_CANDIDATES = (
    _SERVICE_DIR / "VERSION",  # Docker image
    _SERVICE_DIR.parent.parent / "VERSION",  # repository checkout
)
UNKNOWN = "unknown"


def _read_version() -> str:
    for candidate in _VERSION_FILE_CANDIDATES:
        if candidate.is_file():
            text = candidate.read_text(encoding="utf-8").strip()
            if text:
                return text
    return UNKNOWN


def _git_commit() -> str:
    from_env = os.environ.get("BRDR_GIT_COMMIT", "").strip()
    if from_env:
        return from_env
    try:
        result = subprocess.run(
            ["git", "describe", "--always", "--dirty", "--abbrev=12", "--exclude=*"],
            cwd=_SERVICE_DIR,
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
        return result.stdout.strip() or UNKNOWN
    except (OSError, subprocess.SubprocessError):
        return UNKNOWN


def _package_version(name: str) -> str:
    try:
        return version(name)
    except PackageNotFoundError:
        return UNKNOWN


APP_VERSION = _read_version()
GIT_COMMIT = _git_commit()
BUILD_DATE = os.environ.get("BRDR_BUILD_DATE", "").strip() or UNKNOWN
BRDR_VERSION = _package_version("brdr")


def version_info() -> dict[str, str]:
    return {
        "service": "brdr-webservice",
        "version": APP_VERSION,
        "git_commit": GIT_COMMIT,
        "build_date": BUILD_DATE,
        "brdr_version": BRDR_VERSION,
        "python_version": platform.python_version(),
    }
