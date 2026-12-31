"""Runs inside the container as process 1. It never runs on the host.

Same protocol as node-guest.mjs: header and files arrive on stdin, logs leave on stderr, and the result leaves on
stdout on one line that starts with a secret. The tests run in a child process that is given no secret. It hands its
counts to this process over a pipe of its own, and only this process writes the result.

Limit: code under test shares the child with the test framework. It cannot write the final line, and ending the process
early counts as a failure, but code that attacks the framework itself could still misreport its own run.
"""

import ctypes
import io
import json
import os
import signal
import subprocess
import sys
import tarfile
import threading

WORK = "/work"

RUNNER = r'''
import json, os, sys


# Everything lives in functions, so that tests find no counters or pipe as attributes of `__main__`.
def main():
    channel = os.fdopen(int(sys.argv[1]), "w")
    kind = sys.argv[2]
    site = sys.argv[3]
    sys.argv = [kind]
    if os.path.isdir("src"):
        sys.path.insert(1, os.path.abspath("src"))
    passed, failed, skipped = [], [], []

    def unittest_suite():
        import unittest

        class Result(unittest.TextTestResult):
            def addSuccess(self, test):
                super().addSuccess(test)
                passed.append(test.id())

            def addError(self, test, err):
                super().addError(test, err)
                failed.append(test.id())

            def addFailure(self, test, err):
                super().addFailure(test, err)
                failed.append(test.id())

            def addSubTest(self, test, subtest, err):
                super().addSubTest(test, subtest, err)
                if err is not None:
                    failed.append(subtest.id())

            def addSkip(self, test, reason):
                super().addSkip(test, reason)
                skipped.append(test.id())

            def addExpectedFailure(self, test, err):
                super().addExpectedFailure(test, err)
                skipped.append(test.id())

            def addUnexpectedSuccess(self, test):
                super().addUnexpectedSuccess(test)
                failed.append(test.id())

        # `unittest discover` finds nothing below a directory without __init__.py, so the two usual names get a turn
        # as well. One with that file is found from "." already, and would run twice.
        suite = unittest.TestSuite()
        for start in [".", "tests", "test"]:
            if not os.path.isdir(start) or (start != "." and os.path.isfile(os.path.join(start, "__init__.py"))):
                continue
            suite.addTests(unittest.TestLoader().discover(start))
        if suite.countTestCases() > 0:
            outcome = unittest.TextTestRunner(stream=sys.stderr, resultclass=Result, verbosity=1).run(suite)
            # unittest keeps its own lists, which must agree.
            return 0 if outcome.wasSuccessful() and not failed else 1
        print("No tests were found.", file=sys.stderr)
        return 0


    def pytest_suite():
        sys.path.insert(1, site)
        import pytest

        class Collector:
            def pytest_runtest_logreport(self, report):
                if report.failed:
                    failed.append(report.nodeid if report.when == "call" else f"{report.nodeid} ({report.when})")
                elif report.skipped or (report.when == "call" and hasattr(report, "wasxfail")):
                    skipped.append(report.nodeid)
                elif report.when == "call":
                    passed.append(report.nodeid)

            def pytest_collectreport(self, report):
                if report.failed:
                    failed.append(f"{report.nodeid} (collection)")
                elif report.skipped:
                    skipped.append(report.nodeid)

        options = ["-p", "no:cacheprovider", "--color=no", "--continue-on-collection-errors"]
        code = int(pytest.main(options, plugins=[Collector()]))
        # Exit code 5 only means that there are no tests, which is no failure. Node says 0 for that as well, and a change
        # still needs at least one passing test.
        return 0 if code == 5 and not failed else code


    code = {"python-unittest": unittest_suite, "python-pytest": pytest_suite}[kind]()
    json.dump(
        {"passed": len(passed), "skipped": len(skipped), "failed": len(failed), "failed_tests": failed[:5000]},
        channel,
    )
    channel.close()
    sys.stderr.flush()
    os._exit(code)


main()
'''


def read_exact(length):
    data = sys.stdin.buffer.read(length)
    if len(data) != length:
        raise SystemExit("the input ended early")
    return data


header = json.loads(read_exact(int.from_bytes(read_exact(4), "big")))
# Packages that we fetched. No project can have a folder of this name, because it is a different one every time.
site = os.path.join(WORK, header["site"])
result_lock = threading.Lock()


def finish(result):
    # Never released: whoever comes first writes the only result.
    result_lock.acquire()
    line = f"\n@{header['nonce']} {json.dumps(result)}\n".encode()
    while line:
        line = line[os.write(1, line):]
    os._exit(0)


def failure(code, timed_out=False):
    return {"exit_code": code, "timed_out": timed_out, "passed": 0, "failed": 0, "skipped": 0, "failed_tests": []}


def unpack_files():
    for name, size, executable in header["files"]:
        target = os.path.join(WORK, name)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "xb") as handle:
            handle.write(read_exact(size))
        os.chmod(target, 0o755 if executable else 0o644)


def unpack_archive():
    if header["archive_bytes"]:
        data = io.BytesIO(read_exact(header["archive_bytes"]))
        with tarfile.open(fileobj=data) as archive:
            archive.extractall(WORK, filter="data")


def pip_fetch():
    """Reaches PyPI and nothing else, and runs no repository code: only pip, installing hash-pinned wheels."""
    with open("/tmp/requirements.txt", "w") as handle:
        handle.write(header["requirements"])
    command = [
        sys.executable, "-I", "-m", "pip", "install", "--isolated", "--no-input", "--no-deps", "--no-compile",
        "--no-cache-dir", "--disable-pip-version-check", "--only-binary=:all:", "--require-hashes",
        "--index-url", "https://pypi.org/simple", "--proxy", os.environ["HTTPS_PROXY"], "--target", site, "-r", "/tmp/requirements.txt",
    ]
    done = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=2, timeout=header["wall_clock_ms"] / 1000)
    if done.returncode != 0:
        os._exit(91)
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|", format=tarfile.GNU_FORMAT) as archive:
        archive.add(site, arcname=header["site"])
    sys.stdout.flush()
    os._exit(0)


def run_suite():
    timer = threading.Timer(header["wall_clock_ms"] / 1000, lambda: finish(failure(124, True)))
    timer.daemon = True
    timer.start()
    # Without this, a test could open this process's memory or its standard output through /proc. 4 is PR_SET_DUMPABLE.
    if ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) != 0:
        finish(failure(1))
    read_end, write_end = os.pipe()
    environment = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTEST_DISABLE_PLUGIN_AUTOLOAD="1")
    child = subprocess.Popen(
        [sys.executable, "-u", "-c", RUNNER, str(write_end), header["task"], site],
        stdin=subprocess.DEVNULL, stdout=2, stderr=2, pass_fds=(write_end,), env=environment,
        preexec_fn=lambda: signal.signal(signal.SIGINT, signal.default_int_handler),
    )
    os.close(write_end)
    received = bytearray()
    # A stray grandchild can hold the pipe open, so the end of the child counts as the end of the message.
    reader = threading.Thread(target=lambda: receive(read_end, received), daemon=True)
    reader.start()
    code = child.wait()
    reader.join(2)
    try:
        report = json.loads(bytes(received))
        counts = {name: report[name] for name in ("passed", "failed", "skipped", "failed_tests")}
    except (ValueError, KeyError, TypeError):
        os.write(2, b"\nThe test runner did not report its results.\n")
        finish(failure(code if code > 0 else 1))
    # The exit code is the child's own, not something it wrote. The host checks the shape of the counts.
    finish({**counts, "exit_code": code, "timed_out": False})


def receive(descriptor, into):
    while len(into) < 4 * 1024 * 1024:
        chunk = os.read(descriptor, 65536)
        if not chunk:
            return
        into.extend(chunk)


signal.signal(signal.SIGINT, signal.SIG_IGN)
os.chdir(WORK)
if header["task"] == "pip-fetch":
    pip_fetch()
unpack_files()
unpack_archive()
run_suite()
