"""Exercise Desktop Semgrep target filtering with the installed candidate lock."""

import json
from importlib.metadata import version
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import certifi
from ruamel.yaml import YAML


ROOT = Path(__file__).resolve().parents[3]
SEMGREP = Path(sys.executable).parent / "semgrep"


class SemgrepDependencyCompatibilityTests(unittest.TestCase):
    def setUp(self):
        self.assertEqual(version("semgrep"), "1.186.0")
        self.assertGreaterEqual(int(version("wcmatch").split(".")[0]), 13)
        self.temporary = tempfile.TemporaryDirectory(prefix="semgrep-compat-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        # This is intentionally the candidate checkout's ignore file: the
        # compatibility job is read-only and must exercise PR rule *and* ignore
        # configuration before the write-scoped scan consumes the trusted copy.
        shutil.copyfile(ROOT / ".semgrepignore", self.root / ".semgrepignore")
        self.environment = os.environ.copy()
        self.environment["PATH"] = str(SEMGREP.parent) + os.pathsep + os.defpath
        # Keep a Homebrew-installed scanner outside this candidate-lock probe.
        # Semgrep otherwise discovers `pysemgrep` from the host PATH on macOS.
        from semgrep.semgrep_core import SemgrepCore

        self.environment["SEMGREP_CORE"] = str(SemgrepCore.path())
        self.environment["SEMGREP_SEND_METRICS"] = "off"
        self.environment["SEMGREP_LOG_FILE"] = str(self.root / "semgrep.log")
        self.environment.setdefault("SSL_CERT_FILE", certifi.where())
        self.environment["PYTHONSAFEPATH"] = "1"
        self.environment.pop("PYTHONPATH", None)

        sources = {
            "targets/src/window.ts": "const options = { nodeIntegration: true };\n",
            "targets/src/window.test.ts": "const options = { nodeIntegration: true };\n",
            "targets/.hidden/window.ts": "const options = { nodeIntegration: true };\n",
            "targets/scripts/window.ts": "const options = { nodeIntegration: true };\n",
        }
        for relative, contents in sources.items():
            target = self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(contents)

    def scan(self, config, excludes=(), ignore_filename=None, baseline=None):
        args = [
            str(SEMGREP),
            "scan",
            "--config",
            str(config),
            "--json",
            "--quiet",
            "--metrics=off",
            "--disable-version-check",
            "--no-git-ignore",
            "--project-root=.",
        ]
        for pattern in excludes:
            args.extend(["--exclude", pattern])
        if ignore_filename:
            args.append(f"--x-semgrepignore-filename={ignore_filename}")
        if baseline:
            args.append(f"--baseline-commit={baseline}")
        args.append("targets")
        result = subprocess.run(
            args,
            cwd=self.root,
            env=self.environment,
            text=True,
            capture_output=True,
            timeout=60,
        )
        self.assertIn(result.returncode, (0, 1), result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["errors"], [])
        return sorted(item["path"] for item in data["results"])

    def test_desktop_electron_rule_excludes_tests_and_matches_production(self):
        self.assertEqual(
            self.scan(ROOT / ".semgrep/concord-electron.yml"),
            ["targets/.hidden/window.ts", "targets/scripts/window.ts", "targets/src/window.ts"],
        )

    def test_cli_exclusion_preserves_unexcluded_desktop_targets(self):
        self.assertEqual(
            self.scan(ROOT / ".semgrep/concord-electron.yml", ("**/scripts/**",)),
            ["targets/.hidden/window.ts", "targets/src/window.ts"],
        )

    def test_every_form_of_a_shell_command_is_found(self):
        module = "node:child_process"
        commands = (
            f"import * as cp from '{module}';\ncp.exec(a);\n",
            f"import {{ spawn, exec as run }} from '{module}';\nrun(a);\n",
            f"const cp = require('{module}');\ncp.exec(a);\n",
            f"const {{ exec: run }} = require('{module}');\nrun(a);\n",
            f"require('{module}').exec(a);\n",
            f"const run = (await import('{module}')).exec;\n",
            f"import {{ spawn }} from '{module}';\nspawn(a, [], {{ shell: true }});\n",
        )
        allowed = "/a/.exec(b);\nconst options = { shell: false };\n"
        for index, code in enumerate((*commands, allowed)):
            (self.root / f"targets/{index}.ts").write_text(code)
        rules = {rule: self.scan_rule(rule) for rule in ("child-process-module", "shell")}
        expected = {f"targets/{index}.ts" for index in range(len(commands))}
        self.assertEqual(rules, {"child-process-module": expected, "shell": expected})

    def scan_rule(self, name):
        rules = YAML(typ="safe").load((ROOT / ".semgrep/concord-injection.yml").read_text())["rules"]
        config = self.root / f"{name}.yml"
        config.write_text(json.dumps({"rules": [r for r in rules if r["id"] == f"concord-injection-{name}"]}))
        return set(self.scan(config))

    def test_reviewed_child_process_files_still_use_it(self):
        rules = YAML(typ="safe").load((ROOT / ".semgrep/concord-injection.yml").read_text())["rules"]
        rule = next(r for r in rules if r["id"] == "concord-injection-child-process-module")
        reviewed = [path for path in rule["paths"]["exclude"] if "*" not in path]
        self.assertTrue(reviewed)
        # A new file is listed before it is added, so a listed file can be absent.
        for path in filter(lambda name: (ROOT / name).exists(), reviewed):
            with self.subTest(path=path):
                self.assertIn("child_process", (ROOT / path).read_text())

    def test_runtime_ignore_boundary_with_baseline_scan(self):
        trusted = self.root / ".semgrepignore-trusted.test"
        trusted.write_text((ROOT / ".semgrepignore").read_text() + "\ntargets/scripts/\n")
        (self.root / ".semgrepignore").write_text("targets/\n")
        (self.root / "targets/src/.semgrepignore").write_text("window.ts\n")
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)
        subprocess.run(["git", "add", "."], cwd=self.root, check=True)
        subprocess.run(
            ["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
             "commit", "-qm", "baseline"],
            cwd=self.root, check=True,
        )
        baseline = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=self.root, text=True).strip()
        for relative in ("targets/src/window.ts", "targets/scripts/window.ts"):
            with (self.root / relative).open("a") as source:
                source.write("const anotherWindow = { nodeIntegration: true };\n")
        self.assertEqual(
            self.scan(ROOT / ".semgrep/concord-electron.yml",
                      ignore_filename=trusted.name, baseline=baseline),
            ["targets/src/window.ts"],
        )

    def test_target_manager_globs_keep_desktop_path_semantics(self):
        from semgrep.target_manager import TargetManager

        cases = (
            ("desktop/src/window.test.ts", "**/*.test.*", True),
            ("desktop/src/window.ts", "**/*.test.*", False),
            ("desktop/scripts/window.ts", "**/scripts/**", True),
            ("desktop/src/scripts/window.ts", "**/scripts/**", True),
            ("desktop/src/window.ts", "**/scripts/**", False),
            (".hidden/window.ts", "**/*.test.*", False),
        )
        for path, pattern, expected in cases:
            with self.subTest(path=path, pattern=pattern):
                self.assertEqual(TargetManager._globmatch(path, pattern), expected)

    def test_a_finding_keeps_one_line_for_its_location_and_one_for_its_message(self):
        workflow = YAML(typ="safe").load((ROOT / ".github/workflows/semgrep.yml").read_text())
        steps = {step.get("id"): step for step in workflow["jobs"]["semgrep"]["steps"]}
        breaks = ("\n", "\r", "\r\n", "\u2028", "\x85")
        finding = {
            "check_id": "rule",
            "path": "src/a" + "```".join(breaks) + "b.ts",
            "start": {"line": 1},
            "extra": {"severity": "ERROR", "message": "first" + "```".join(breaks) + "second\n"},
        }
        reports = {"custom": "semgrep-errors.txt", "community": "semgrep-community-text.txt"}
        (self.root / "changed-code").write_bytes(b"")
        for step, text in reports.items():
            with self.subTest(step=step):
                (self.root / f"semgrep-{step}.json").write_text(
                    json.dumps({"results": [finding], "paths": {"scanned": []}})
                )
                script = steps[step]["run"].split("<<'PY'\n", 1)[1].split("\nPY\n", 1)[0]
                subprocess.run(
                    [sys.executable, "-c", script],
                    env={
                        **self.environment,
                        "SEMGREP_REPORTS": str(self.root),
                        "GITHUB_OUTPUT": str(self.root / "output"),
                        "SCAN_EXIT": "1",
                    },
                    check=True,
                    capture_output=True,
                    timeout=10,
                )
                lines = (self.root / text).read_bytes().decode().splitlines()
                self.assertEqual(len(lines), 3, lines)
                self.assertRegex(lines[0], r"^\[ERROR\] rule  src/a.*b\.ts:1$")
                self.assertRegex(lines[1], r"^  first.*second$")

    def test_hostile_multistar_pattern_returns_within_limit(self):
        expression = (
            "from wcmatch import glob; "
            "assert not glob.globmatch('uploads/' + '_' * 200, "
            "'uploads/*_*_*_*_*.csv', flags=glob.GLOBSTAR | glob.DOTGLOB)"
        )
        subprocess.run(
            [sys.executable, "-c", expression],
            cwd=self.root,
            env=self.environment,
            check=True,
            timeout=3,
        )


if __name__ == "__main__":
    unittest.main()
