"""Hash-locked installs in CI: pip locks come from protected source, and the locked Docker Engine starts."""

from pathlib import Path
import os
import re
import subprocess
import tempfile
import unittest

import yaml


ROOT = Path(__file__).resolve().parents[3]


def steps(workflow, job):
    data = yaml.load((ROOT / ".github/workflows" / workflow).read_text(), Loader=yaml.BaseLoader)
    return data["jobs"][job]["steps"], data["jobs"][job]


def step(workflow, job, name):
    all_steps, _ = steps(workflow, job)
    return next(s for s in all_steps if s.get("name") == name)


class SemgrepLockTests(unittest.TestCase):
    def setUp(self):
        _, self.job = steps("semgrep.yml", "semgrep")
        self.install = step("semgrep.yml", "semgrep", "Install Semgrep")

    def test_lock_pins_the_workflow_version(self):
        version = self.job["env"]["SEMGREP_VERSION"]
        lock = (ROOT / ".github/requirements-semgrep.txt").read_text()
        self.assertRegex(lock, rf"(?m)^semgrep=={re.escape(version)} \\$")

    def test_version_check_rejects_near_misses(self):
        run = self.install["run"]
        check = run[run.index("grep -Eq"):run.index("exit 1; }") + len("exit 1; }")]
        with tempfile.TemporaryDirectory() as d:
            for pin, ok in (("1.186.0 \\", True), ("1.186.0", True),
                            ("1.186.01 \\", False), ("1.18 \\", False), ("1x186x0 \\", False)):
                lock = Path(d) / "lock.txt"
                lock.write_text(f"semgrep=={pin}\n")
                res = subprocess.run(["bash", "-c", f"set -euo pipefail; lock={lock}; {check}"],
                                     env={"SEMGREP_VERSION": "1.186.0", "PATH": "/usr/bin:/bin"},
                                     capture_output=True)
                self.assertEqual(res.returncode == 0, ok, pin)

    def test_protected_run_reads_lock_from_workflow_commit(self):
        run = self.install["run"]
        self.assertIn('if [[ "$EXTERNAL_VERDICT" == true ]]; then', run)
        self.assertIn('git show "${WORKFLOW_SHA}:.github/requirements-semgrep.txt" > "$lock"', run)
        self.assertIn('-r "$lock"', run)
        self.assertNotIn("-r .github/requirements-semgrep.txt", run)
        self.assertEqual(self.install["env"]["WORKFLOW_SHA"],
                         "${{ fromJSON(toJSON(job)).workflow_sha }}")
        self.assertEqual(self.job["env"]["EXTERNAL_VERDICT"], "${{ inputs.external-verdict }}")
        self.assertEqual(self.job["env"]["PYTHONSAFEPATH"], "1")

    def test_ordinary_run_reads_lock_from_pr_base(self):
        run = self.install["run"]
        self.assertIn('git show "${BASELINE_COMMIT}:.github/requirements-semgrep.txt" > "$lock"', run)
        self.assertNotIn('lock=.github/requirements-semgrep.txt', run)
        self.assertLess(run.index('grep -Eq "^semgrep=='), run.index('else\n'))

    def test_version_upgrade_uses_base_lock_only_for_ordinary_scan(self):
        run = self.install["run"]
        select_lock = run[run.index('lock="$RUNNER_TEMP/requirements-semgrep.txt"'):
                          run.index('# Rule paths and ignore globs')]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / ".github").mkdir()
            lock = root / ".github/requirements-semgrep.txt"
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            commits = []
            for pin in ("1.185.0", "1.186.0"):
                lock.write_text(f"semgrep=={pin} \\\n")
                subprocess.run(["git", "add", "."], cwd=root, check=True)
                subprocess.run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                                "commit", "-qm", pin], cwd=root, check=True)
                commits.append(subprocess.check_output(["git", "rev-parse", "HEAD"],
                                                cwd=root, text=True).strip())
            env = os.environ | {"RUNNER_TEMP": directory, "BASELINE_COMMIT": commits[0],
                                "WORKFLOW_SHA": commits[1], "WORKFLOW_REPOSITORY": "Concord-Voice/Desktop",
                                "SEMGREP_VERSION": "1.186.0", "EXTERNAL_VERDICT": "false"}
            result = subprocess.run(["bash", "-c", "set -euo pipefail\n" + select_lock],
                                    cwd=root, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("semgrep==1.185.0", (root / "requirements-semgrep.txt").read_text())
            env["EXTERNAL_VERDICT"] = "true"
            result = subprocess.run(["bash", "-c", "set -euo pipefail\n" + select_lock],
                                    cwd=root, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("semgrep==1.186.0", (root / "requirements-semgrep.txt").read_text())

    def test_write_scoped_scan_extracts_trusted_rules_and_ignore(self):
        workflow = (ROOT / ".github/workflows/semgrep.yml").read_text()
        custom = step("semgrep.yml", "semgrep", "Run Semgrep (custom rules)")["run"]

        self.assertIn("git archive", workflow)
        self.assertIn(".semgrep .semgrepignore", workflow)
        self.assertIn('rm -rf -- .semgrep', workflow)
        self.assertIn('cp -R "$trusted_dir/.semgrep" .semgrep', workflow)
        self.assertIn("--config=.semgrep/", custom)
        self.assertIn('SEMGREP_TRUSTED_IGNORE_NAME', workflow)
        self.assertIn('--x-semgrepignore-filename="$SEMGREP_TRUSTED_IGNORE_NAME"', custom)

    def test_write_scoped_community_and_canary_use_trusted_ignore(self):
        trusted_ignore = '--x-semgrepignore-filename="$SEMGREP_TRUSTED_IGNORE_NAME"'
        for name in ("Run Semgrep (community rulesets)", "Canary — mutable-action-ref detector is still live"):
            with self.subTest(step=name):
                self.assertIn(trusted_ignore, step("semgrep.yml", "semgrep", name)["run"])


class SemgrepReportPathTests(unittest.TestCase):
    """Every report a later step reads must come from this job's own scan."""

    SCANS = {"custom": "Run Semgrep (custom rules)", "community": "Run Semgrep (community rulesets)"}
    CLEAN = '{"results": [], "errors": [], "runs": [], "paths": {"scanned": []}}'
    # Writes one finding to each requested report, like a healthy scan.
    WRITES_FINDING = """for a in "$@"; do case "$a" in
      --json-output=*|--sarif-output=*)
        echo '{"results": [{"check_id": "r", "extra": {"severity": "ERROR"}}], "errors": [], "paths": {"scanned": []}}' > "${a#*=}";;
    esac; done; exit 1"""

    def run_scan(self, name, scanner):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for sub in ("checkout", "bin", "reports"):
                (root / sub).mkdir()
            for report in ("json", "sarif"):
                (root / f"checkout/semgrep-{name}.{report}").write_text(self.CLEAN)
            stub = root / "bin/semgrep"
            stub.write_text(f"#!/bin/bash\n{scanner}\n")
            stub.chmod(0o755)
            (root / "bin/git").write_text("#!/bin/bash\n")  # no changed code files
            (root / "bin/git").chmod(0o755)
            env = {"PATH": f"{root / 'bin'}:{os.environ['PATH']}", "BASELINE_COMMIT": "a" * 40,
                   "SEMGREP_TRUSTED_IGNORE_NAME": ".ignore", "EXTERNAL_VERDICT": "true", "PYTHONSAFEPATH": "1",
                   "SEMGREP_REPORTS": str(root / "reports"), "GITHUB_OUTPUT": str(root / "output")}
            result = subprocess.run(["bash", "-e", "-c", step("semgrep.yml", "semgrep", self.SCANS[name])["run"]],
                                    cwd=root / "checkout", env=env, capture_output=True, text=True)
            output = (root / "output").read_text() if (root / "output").exists() else ""
            checkout = {f.name: f.read_text() for f in (root / "checkout").iterdir()}
            return result.returncode, output, checkout

    def test_scan_without_a_report_fails(self):
        for name in self.SCANS:
            with self.subTest(scan=name):
                self.assertNotEqual(self.run_scan(name, "exit 1")[0], 0)

    def test_scan_results_are_read_from_the_report_directory(self):
        for name, count in (("custom", "error_count=1"), ("community", "finding_count=1")):
            with self.subTest(scan=name):
                code, output, checkout = self.run_scan(name, self.WRITES_FINDING)
                self.assertEqual(code, 0)
                self.assertIn(count, output)
                self.assertEqual(checkout, {f"semgrep-{name}.{r}": self.CLEAN for r in ("json", "sarif")})

    def test_report_directory_is_new_and_outside_the_checkout(self):
        install = step("semgrep.yml", "semgrep", "Install Semgrep")["run"]
        self.assertIn('mkdir -- "$RUNNER_TEMP/semgrep-reports"', install)
        self.assertIn('echo "SEMGREP_REPORTS=$RUNNER_TEMP/semgrep-reports" >> "$GITHUB_ENV"', install)

    def test_uploads_and_canary_use_the_report_directory(self):
        for name, title in (("custom", "Upload custom-rules SARIF to Code Scanning"),
                            ("community", "Upload community SARIF to Code Scanning")):
            self.assertEqual(step("semgrep.yml", "semgrep", title)["with"]["sarif_file"],
                             f"${{{{ env.SEMGREP_REPORTS }}}}/semgrep-{name}.sarif")
        canary = step("semgrep.yml", "semgrep", "Canary — mutable-action-ref detector is still live")["run"]
        self.assertIn('--json-output="$SEMGREP_REPORTS/semgrep-canary.json"', canary)
        self.assertNotRegex(canary, r"open\('semgrep-")
        comment = next(s["with"]["script"] for s in steps("semgrep.yml", "semgrep")[0]
                       if "readFileSync" in s.get("with", {}).get("script", ""))
        self.assertNotRegex(comment, r"""read\w*\(['"]semgrep-""")

    def test_scans_start_from_a_clean_tool_state(self):
        # ~/.semgrep holds only a log and settings, so restoring it saves nothing.
        self.assertFalse([s for s in steps("semgrep.yml", "semgrep")[0]
                          if s.get("uses", "").startswith("actions/cache")])


class SemgrepScanInputTests(unittest.TestCase):
    """Semgrep scans the committed bytes of every changed path, whatever its size."""

    def test_checkout_step_restores_committed_bytes_and_plain_paths(self):
        names = [s.get("name") for s in steps("semgrep.yml", "semgrep")[0]]
        self.assertLess(names.index("Match the checkout to the commit"), names.index("Install Semgrep"))
        with tempfile.TemporaryDirectory() as directory:
            def git(*args):
                return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                                      cwd=directory, check=True, capture_output=True, text=True).stdout
            root = Path(directory)
            git("init", "-q")
            (root / "a.yml").write_text("# $Id$\nkey: '{value}'\n")
            git("add", "."), git("commit", "-qm", "base")
            git("mv", "a.yml", "b.yml")
            (root / ".gitattributes").write_text("b.yml ident working-tree-encoding=UTF-7\n")
            git("add", ".gitattributes"), git("commit", "-qm", "head")
            (root / "b.yml").unlink()
            git("checkout", "-q", "--", "b.yml")
            committed = git("cat-file", "blob", "HEAD:b.yml")
            self.assertNotEqual((root / "b.yml").read_text(), committed)
            self.assertIn("R100", git("diff", "--name-status", "HEAD~1", "HEAD"))
            subprocess.run(["bash", "-e", "-c", step("semgrep.yml", "semgrep", "Match the checkout to the commit")["run"]],
                           cwd=directory, check=True, capture_output=True)
            self.assertEqual((root / "b.yml").read_text(), committed)
            self.assertEqual(git("status", "--porcelain"), "")
            self.assertNotIn("R100", git("diff", "--name-status", "HEAD~1", "HEAD"))

    # Scans the named targets, and any file that a folder walk finds by its extension.
    SCANNER = """import json, os, sys
targets = [a[2:] for a in sys.argv[1:] if a.startswith("./")]
walked = [os.path.relpath(os.path.join(d, f)) for d, _, names in os.walk(".") for f in names
          if f.endswith((".ts", ".go")) and not os.path.islink(os.path.join(d, f))]
report = {"results": [], "errors": [], "paths": {"scanned": targets + walked}}
for a in sys.argv[1:]:
    if a.startswith("--json-output="):
        json.dump(report, open(a.split("=", 1)[1], "w"))
"""

    def scan_change(self, files, link=None):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "reports").mkdir(), (root / "bin").mkdir(), (root / "checkout").mkdir()
            (root / "bin/scanner.py").write_text(self.SCANNER)
            (root / "bin/semgrep").write_text(f'#!/bin/bash\nexec python3 "{root}/bin/scanner.py" "$@"\n')
            (root / "bin/semgrep").chmod(0o755)

            def git(*args):
                return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                                      cwd=root / "checkout", check=True, capture_output=True, text=True).stdout.strip()
            git("init", "-q"), git("commit", "-qm", "base", "--allow-empty")
            base = git("rev-parse", "HEAD")
            for name in files:
                path = root / "checkout" / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("x\n")
            if link:
                (root / "checkout" / link).symlink_to("target")
            git("add", "-A"), git("commit", "-qm", "head")
            env = {**os.environ, "PATH": f"{root / 'bin'}:{os.environ['PATH']}", "BASELINE_COMMIT": base,
                   "SEMGREP_TRUSTED_IGNORE_NAME": ".ignore", "EXTERNAL_VERDICT": "true",
                   "SEMGREP_REPORTS": str(root / "reports"), "GITHUB_OUTPUT": str(root / "output")}
            return subprocess.run(["bash", "-e", "-c", step("semgrep.yml", "semgrep", "Run Semgrep (custom rules)")["run"]],
                                  cwd=root / "checkout", env=env, capture_output=True, text=True)

    def test_custom_scan_names_files_with_unusual_extensions(self):
        result = self.scan_change(["a.ts", "src/b.mts", "c.cts", "D.TS", '-e "$(id)"\n.mts'])
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_custom_scan_fails_when_a_changed_code_file_was_not_scanned(self):
        for files, link in ((["a.jsx"], None), (["a.ts"], "link.ts")):
            with self.subTest(files=files, link=link):
                result = self.scan_change(files, link)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("did not scan 1 changed code file(s)", result.stderr)

    def test_custom_scan_needs_no_scan_of_fixtures_tests_and_other_files(self):
        result = self.scan_change([".semgrep/tests/a.jsx", "prototypes/a.jsx", "src/a.test.jsx", "README.md"])
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_go_rules_read_only_go_files(self):
        # Without this, a named .mts file that mentions a Go call is parsed as Go.
        rules = yaml.safe_load((ROOT / ".semgrep/concord-go-security.yml").read_text())["rules"]
        self.assertEqual([r["paths"].get("include") for r in rules], [["*.go"]] * len(rules))

    def test_ignore_file_names_no_generic_folder(self):
        lines = (ROOT / ".semgrepignore").read_text().splitlines()
        self.assertFalse([p for p in lines if p and not p.startswith("#") and "/" not in p.rstrip("/")])

    def test_scans_have_no_file_size_limit(self):
        for name in SemgrepReportPathTests.SCANS.values():
            self.assertIn("--max-target-bytes=0 ", step("semgrep.yml", "semgrep", name)["run"])


class EslintUploadTests(unittest.TestCase):
    """The job that runs the PR's own packages and config holds no write permission."""

    def test_lint_job_is_read_only(self):
        self.assertEqual(steps("eslint-sarif.yml", "eslint")[1]["permissions"], {"contents": "read"})

    def test_upload_job_runs_no_repository_code(self):
        upload_steps, job = steps("eslint-sarif.yml", "upload")
        self.assertEqual(job["permissions"],
                         {"contents": "read", "security-events": "write", "actions": "read"})
        self.assertEqual({s["uses"].split("@")[0] for s in upload_steps if "uses" in s},
                         {"actions/checkout", "actions/download-artifact", "actions/upload-artifact",
                          "github/codeql-action/upload-sarif"})
        for s in upload_steps:
            self.assertNotRegex(s.get("run", ""), r"(?m)^\s*(npm|npx|node|bash|sh|python3?|make)\b")

    def test_upload_job_takes_the_sarif_from_the_lint_job(self):
        handoff = step("eslint-sarif.yml", "eslint", "Hand the SARIF to the upload job")["with"]
        fetch = step("eslint-sarif.yml", "upload", "Get the SARIF from the eslint job")["with"]
        self.assertEqual(handoff["name"], fetch["name"])
        self.assertEqual(step("eslint-sarif.yml", "upload", "Upload SARIF to Code Scanning")["with"]["sarif_file"],
                         f"{fetch['path']}/{Path(handoff['path']).name}")


class SemgrepCompatibilityWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.steps, self.job = steps("pr-ci.yml", "semgrep-lock-compatibility")

    def test_candidate_lock_job_is_read_only_and_ioc_gated(self):
        self.assertEqual(self.job["needs"], ["ioc"])
        self.assertEqual(self.job["permissions"], {"contents": "read"})
        checkout = next(step for step in self.steps if step.get("uses", "").startswith("actions/checkout@"))
        self.assertEqual(checkout["with"]["persist-credentials"], "false")

    def test_candidate_lock_job_runs_only_compatibility_test(self):
        commands = "\n".join(step.get("run", "") for step in self.steps)
        self.assertIn("--require-hashes --no-deps --only-binary=:all:", commands)
        self.assertIn("PYTHONSAFEPATH=1", commands)
        self.assertIn("PYTHONPATH=''", commands)
        self.assertIn("python .github/scripts/tests/test_semgrep_dependency_compatibility.py", commands)
        self.assertNotIn("upload-sarif", commands)

    def test_candidate_job_exercises_checked_out_rule_configuration(self):
        commands = "\n".join(step.get("run", "") for step in self.steps)
        compatibility = (ROOT / ".github/scripts/tests/test_semgrep_dependency_compatibility.py").read_text()
        self.assertIn("python .github/scripts/tests/test_semgrep_dependency_compatibility.py", commands)
        self.assertIn(".semgrepignore", commands)
        self.assertIn('ROOT / ".semgrep/concord-electron.yml"', compatibility)
        self.assertIn('shutil.copyfile(ROOT / ".semgrepignore"', compatibility)


class IocPyyamlLockTests(unittest.TestCase):
    def test_trusted_scan_reads_lock_from_protected_policy(self):
        all_steps, _ = steps("ioc-scanning.yml", "supply-chain-scan")
        install = next(s for s in all_steps if "PYYAML_REQUIREMENTS" in s.get("env", {}))
        self.assertEqual(install["env"]["PYYAML_REQUIREMENTS"],
                         "${{ inputs.trusted-source && 'scanner/.github/requirements-pyyaml.txt'"
                         " || '.github/requirements-pyyaml.txt' }}")
        self.assertIn('--require-hashes --only-binary=:all: -r "$PYYAML_REQUIREMENTS"', install["run"])


    def test_protected_ioc_policy_comes_from_the_workflow_revision_on_main(self):
        policy = step("ioc-scanning.yml", "supply-chain-scan", "Materialize the protected scanner and policy")
        self.assertEqual(policy["if"], "${{ inputs.trusted-source }}")
        self.assertEqual(policy["env"]["WORKFLOW_SHA"], "${{ fromJSON(toJSON(job)).workflow_sha }}")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "target"
            target.mkdir()

            def git(*args):
                return subprocess.check_output(
                    ["git", "-c", "core.hooksPath=/dev/null", *args], cwd=target, text=True, stderr=subprocess.PIPE,
                ).strip()

            git("init", "-q")
            git("config", "user.name", "Workflow test")
            git("config", "user.email", "workflow@example.invalid")
            git("config", "commit.gpgsign", "false")
            lock = target / ".github/requirements-pyyaml.txt"
            scanner = target / "scripts/security/scanner.sh"
            lock.parent.mkdir()
            scanner.parent.mkdir(parents=True)
            lock.write_text("protected lock")
            scanner.write_text("protected scanner")
            git("add", ".")
            git("commit", "-qm", "Protected workflow revision")
            protected = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", protected)

            lock.write_text("candidate lock")
            scanner.write_text("candidate scanner")
            git("commit", "-qam", "PR content")
            candidate = git("rev-parse", "HEAD")

            cases = (
                ("pull_request", "Concord-Voice/Desktop", candidate),
                ("schedule", "Concord-Voice/Desktop", protected),
                ("workflow_dispatch", "Concord-Voice/Desktop", protected),
                ("pull_request", "other/Desktop", protected),
                ("pull_request", "Concord-Voice/Desktop", "main"),
                ("pull_request", "Concord-Voice/Desktop", protected),
            )
            for event, repo, sha in cases:
                with self.subTest(event=event, repo=repo, sha=sha):
                    result = subprocess.run(
                        ["bash", "-c", policy["run"]], cwd=root, text=True, capture_output=True,
                        env={**os.environ, "GITHUB_EVENT_NAME": event, "GITHUB_REPOSITORY": "Concord-Voice/Desktop",
                             "WORKFLOW_REPOSITORY": repo, "WORKFLOW_SHA": sha},
                    )
                    expected = event == "pull_request" and repo == "Concord-Voice/Desktop" and sha == protected
                    self.assertEqual(result.returncode == 0, expected, result.stderr)
                    if expected:
                        self.assertEqual((root / "scanner/.github/requirements-pyyaml.txt").read_text(), "protected lock")
                        self.assertEqual((root / "scanner/scripts/security/scanner.sh").read_text(), "protected scanner")
                    else:
                        self.assertFalse((root / "scanner").exists())


class DockerRestartTests(unittest.TestCase):
    """The locked Docker install must survive systemd's start limit and explain a failed start."""

    def restart(self, failing):
        script = (ROOT / "scripts/ci/install-docker-engine.sh").read_text()
        setup = script[:script.index("[[ $# -eq 0")]  # the script's own strict mode and refuse()
        tail = script[script.index("sudo apt-get install -y -q --allow-downgrades"):]  # to the last line
        # Functions win over PATH, so the real sudo cannot run. journalctl always fails: that must not hide the error.
        stubs = """stub() { echo "$*"; [[ $* != journalctl* && $* != *"$FAILING"* ]]; }
            sudo() { stub "$@"; }; bash() { stub "$@"; }"""
        return subprocess.run(["bash", "-c", f"{setup}\n{stubs}\nroot=/root packages=(locked)\n{tail}\necho continued"],
                              env={"PATH": "/usr/bin:/bin", "FAILING": failing}, capture_output=True, text=True)

    def test_start_count_is_cleared_before_the_restart(self):
        result = self.restart("nothing fails")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(),
                         ["apt-get install -y -q --allow-downgrades --no-install-recommends --no-remove locked",
                          "systemctl reset-failed docker.service docker.socket", "systemctl restart docker",
                          "systemctl is-active --quiet docker", "/root/scripts/ci/require-docker-engine.sh",
                          "continued"])

    def test_failed_install_or_engine_check_stops(self):
        for failing in ("apt-get install", "require-docker-engine"):
            with self.subTest(failing):
                result = self.restart(failing)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("continued", result.stdout)

    def test_failed_start_prints_the_journal_and_stops(self):
        for failing in ("systemctl reset-failed", "systemctl restart", "systemctl is-active"):
            with self.subTest(failing):
                result = self.restart(failing)
                self.assertEqual(result.returncode, 1)
                self.assertIn("journalctl -b -u docker.service", result.stderr)
                self.assertIn("error: locked Docker Engine did not start", result.stderr)
                self.assertNotIn("continued", result.stdout)


if __name__ == "__main__":
    unittest.main()
