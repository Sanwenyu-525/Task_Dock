"""Apply the native acceptance launcher to standalone Windows performance drivers."""
from pathlib import Path
import os
import subprocess
import sys
from urllib.parse import urlsplit


LAUNCHER = Path(__file__).resolve().parents[1] / "acceptance" / "isolated_desktop.py"


def enter_for_script():
    inside = bool(os.environ.get("TASK_DOCK_ACCEPTANCE_DESKTOP"))
    args = ["--check"] if inside else ["--", sys.executable, *sys.argv]
    status = subprocess.call([sys.executable, str(LAUNCHER), *args])
    if not inside or status:
        sys.exit(status)


def check_target_pid(pid):
    subprocess.run([sys.executable, str(LAUNCHER), "--check-pid", str(pid)], check=True)


def check_target_http(base):
    endpoint = urlsplit(base)
    args = ["--check"]
    if endpoint.hostname in ("localhost", "127.0.0.1", "::1"):
        args = ["--check-port", str(endpoint.port or (443 if endpoint.scheme == "https" else 80))]
    subprocess.run([sys.executable, str(LAUNCHER), *args], check=True)
