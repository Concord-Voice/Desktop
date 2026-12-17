#!/usr/bin/env python3
"""Exercise the actual unsigned lane and fail-closed privilege boundaries."""
import importlib.util
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('unsigned', ROOT / '.github/scripts/verify-unsigned-desktop.py')
unsigned = importlib.util.module_from_spec(spec)
spec.loader.exec_module(unsigned)


def copy_inputs(root):
    shutil.copytree(ROOT / '.github/workflows', root / '.github/workflows')
    (root / '.github/scripts').mkdir()
    shutil.copy(ROOT / '.github/scripts/classify-release.sh', root / '.github/scripts')


class UnsignedDesktopTest(unittest.TestCase):
    def test_checked_in_workflows(self):
        unsigned.verify(ROOT)

    def test_nightly_main_ci_requires_the_existing_release_gates(self):
        workflow = yaml.load(
            (ROOT / '.github/workflows/main-ci.yml').read_text(),
            Loader=yaml.BaseLoader,
        )
        self.assertEqual(workflow['on'], {
            'push': {'branches': ['main']},
            'schedule': [{'cron': '0 7 * * *'}],
        })
        jobs = workflow['jobs']
        changes = jobs['changes']
        self.assertEqual(
            changes['if'],
            "github.repository == 'Concord-Voice/Desktop' && github.ref == 'refs/heads/main'",
        )
        self.assertEqual(
            ' '.join(changes['outputs']['release-requested'].split()),
            "${{ (github.event_name == 'schedule' && steps.pending.outputs.pending == 'true') || "
            "(github.event_name == 'push' && steps.hotfix.outputs.hotfix == 'true' && "
            "(steps.pending.outputs.pending == 'true' || steps.filter.outputs.desktop-release == 'true')) }}",
        )
        dispatch = jobs['build-desktop']
        self.assertEqual(dispatch['name'], 'build-desktop')
        self.assertCountEqual(dispatch['needs'], ['changes', 'ioc', 'eslint', 'codeql', 'scorecard', 'build'])
        self.assertEqual(dispatch['if'], "success() && needs.changes.outputs.release-requested == 'true'")
        self.assertEqual(jobs['ioc']['with']['diff-base'], '${{ needs.changes.outputs.diff-base }}')

    def test_version_extraction_parses_data_without_executing_symlink_target(self):
        workflow = yaml.load(
            (ROOT / '.github/workflows/build-desktop.yml').read_text(),
            Loader=yaml.BaseLoader,
        )
        step = next(step for step in workflow['jobs']['detect-release']['steps']
                    if step.get('id') == 'check')
        commands = [line for line in step['run'].splitlines()
                    if line.startswith('VERSION=')]
        self.assertEqual(len(commands), 1)
        command = commands[0] + '\nprintf "%s\\n" "$VERSION"'
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / 'desktop').mkdir()
            package = root / 'desktop/package.json'
            package.write_text('{"version": "0.2.29"}')
            result = subprocess.run(
                ['bash', '-e', '-o', 'pipefail', '-c', command],
                cwd=root, capture_output=True, text=True, check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), '0.2.29')

            package.unlink()
            (root / 'payload.cjs').write_text(
                "require('node:fs').writeFileSync('executed', 'yes');\n"
                "module.exports = {version: '0.2.29'};\n"
            )
            package.symlink_to('../payload.cjs')
            result = subprocess.run(
                ['bash', '-e', '-o', 'pipefail', '-c', command],
                cwd=root, capture_output=True, text=True, check=False,
            )
            self.assertFalse((root / 'executed').exists(), 'version extraction executed JavaScript')
            self.assertNotEqual(result.returncode, 0)

    def test_rejects_release_capabilities_and_missing_checks(self):
        mutations = {
            'environment': lambda w: w['jobs']['release-build'].update(environment='release'),
            'oidc': lambda w: w['jobs']['release-build']['permissions'].update({'id-token': 'write'}),
            'write token': lambda w: w['permissions'].update(contents='write'),
            'secret': lambda w: w['jobs']['release-build'].update(env={'KEY': '${{ secrets.SIGNING_KEY }}'}),
            'publication': lambda w: w['jobs']['release-build']['steps'].append({'run': 'gh release create tag'}),
            'extra publisher': lambda w: w['jobs'].update(publish={'runs-on': 'ubuntu-latest', 'steps': [{'run': 'true'}]}),
            'privileged event': lambda w: w['on'].update(pull_request_target={}),
            'weak guard': lambda w: w['jobs']['release-build'].update({'if': 'true'}),
            'missing leg': lambda w: w['jobs']['release-build']['strategy']['matrix']['include'].pop(),
            'missing checks': lambda w: w['jobs']['release-build'].update(steps=[]),
            'unfiltered PRs': lambda w: w['on']['pull_request'].pop('paths'),
            'narrowed PR paths': lambda w: w['on']['pull_request']['paths'].__setitem__(0, 'desktop/src/**'),
            'shell path excluded': lambda w: w['on']['pull_request']['paths'].append('!desktop/src/main/**'),
            'workflow path dropped': lambda w: w['on']['pull_request']['paths'].remove('.github/workflows/build-desktop.yml'),
            'probe dropped': lambda w: w['jobs']['release-build'].update(steps=[
                s for s in w['jobs']['release-build']['steps']
                if s.get('name') != 'Run packaged preload and Electron runtime probes']),
            'IOC scope widened': lambda w: w['jobs']['ioc']['permissions'].update({'pull-requests': 'write'}),
            'nested exclusion': lambda w: w['on']['pull_request']['paths'].append('!desktop/src/main/ipc/**'),
            'probe ungated': lambda w: next(s for s in w['jobs']['release-build']['steps']
                                            if s.get('name') == 'Run packaged preload and Electron runtime probes').pop('if'),
            'DMG checker test dropped': lambda w: w['jobs']['release-build'].update(steps=[
                s for s in w['jobs']['release-build']['steps']
                if s.get('name') != 'Test the DMG layout checker against mutated images']),
            'fixed runner': lambda w: w['jobs']['release-build'].update({'runs-on': 'macos-15'}),
            'self-hosted PR leg': lambda w: w['jobs']['release-build']['strategy']['matrix']['include'][2].update(
                pr_os='self-hosted'),
            'PR runner on another leg': lambda w: w['jobs']['release-build']['strategy']['matrix']['include'][0].update(
                pr_os='windows-2022'),
            'single shell file excluded': lambda w: w['on']['pull_request']['paths'].append('!desktop/src/main/main.ts'),
        }
        for label, mutate in mutations.items():
            with self.subTest(label=label), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                copy_inputs(root)
                path = root / '.github/workflows/build-desktop.yml'
                workflow = yaml.load(path.read_text(), Loader=yaml.BaseLoader)
                mutate(workflow)
                path.write_text(yaml.safe_dump(workflow))
                with self.assertRaises(ValueError):
                    unsigned.verify(root)

    def test_rejects_unparseable_shell_path_list(self):
        mutations = {
            'block renamed': lambda s: s.replace('> "$DIFF_METADATA_FILE"', '> "$OTHER_FILE"', 1),
            'double-quoted entry': lambda s: s.replace("  '.github/workflows/build-desktop.yml' \\",
                                                       '  ".github/workflows/build-desktop.yml" \\', 1),
        }
        for label, mutate in mutations.items():
            with self.subTest(label=label), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                copy_inputs(root)
                path = root / '.github/scripts/classify-release.sh'
                text = path.read_text()
                self.assertNotEqual(mutate(text), text)
                path.write_text(mutate(text))
                with self.assertRaises(ValueError):
                    unsigned.verify(root)

    def test_missing_workflow_is_an_error(self):
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(OSError):
            unsigned.verify(pathlib.Path(directory))

    def test_rejects_ioc_bypasses(self):
        mutations = {
            'missing gate': lambda jobs: jobs.pop('ioc'),
            'missing dependency': lambda jobs: jobs['release-build'].update(needs=['detect-release']),
            'failed gate bypass': lambda jobs: jobs['release-build'].update({'if': 'always()'}),
            'ignored scan failure': lambda jobs: jobs['ioc'].update({'continue-on-error': 'true'}),
            'conditional scan': lambda jobs: jobs['ioc'].update({'if': 'false'}),
            'untrusted scanner': lambda jobs: jobs['ioc'].update(uses='other/repo/.github/workflows/ioc.yml@main'),
        }
        for label, mutate in mutations.items():
            with self.subTest(label=label), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                copy_inputs(root)
                path = root / '.github/workflows/build-desktop.yml'
                workflow = yaml.load(path.read_text(), Loader=yaml.BaseLoader)
                mutate(workflow['jobs'])
                path.write_text(yaml.safe_dump(workflow))
                with self.assertRaises(ValueError):
                    unsigned.verify(root)

    def test_rejects_release_tag_build_capabilities(self):
        build = lambda w: w['jobs']['release-build']
        mutations = {
            'branch trigger': lambda w: w['on'].update(push={'branches': ['main']}),
            'dispatch trigger': lambda w: w['on'].update(workflow_dispatch={}),
            'write token': lambda w: w['permissions'].update(contents='write'),
            'release write': lambda w: build(w)['permissions'].update(contents='write'),
            'environment': lambda w: build(w).update(environment='apple'),
            'secret': lambda w: build(w).update(env={'KEY': '${{ secrets.SIGNING_KEY }}'}),
            'self-hosted runs-on': lambda w: build(w).update({'runs-on': 'self-hosted'}),
            'inherited secrets': lambda w: w['jobs']['ioc'].update(secrets='inherit'),
            'secrets as JSON': lambda w: build(w).update(env={'ALL': '${{ toJSON(secrets) }}'}),
            'publication': lambda w: build(w)['steps'].append({'run': 'gh release create v1.0.0'}),
            'extra job': lambda w: w['jobs'].update(publish={'runs-on': 'ubuntu-latest', 'steps': [{'run': 'true'}]}),
            'tag check skipped': lambda w: build(w).update(needs=['ioc']),
            'self-hosted leg': lambda w: build(w)['strategy']['matrix']['include'][0].update(os='blacksmith-4vcpu-windows-2025'),
            'step drift': lambda w: build(w)['steps'].pop(3),
            'unattested upload': lambda w: build(w).update(steps=[
                s for s in build(w)['steps'] if s.get('name') != 'Attest build provenance (Linux)']),
            'scanner gets id-token': lambda w: w['jobs']['sbom']['permissions'].update({'id-token': 'write'}),
            'scanner job dropped': lambda w: w['jobs'].pop('sbom'),
            'attach checks out code': lambda w: w['jobs']['attach-sbom']['steps'].insert(0, {
                'uses': 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'}),
            'attach runs npm': lambda w: w['jobs']['attach-sbom']['steps'].insert(0, {'run': 'npm ci'}),
            'attach runs the scanner': lambda w: w['jobs']['attach-sbom']['steps'].insert(0, {'run': 'syft scan dir:.'}),
            'attach misses a leg': lambda w: w['jobs']['attach-sbom']['strategy']['matrix']['label'].pop(),
            'attach skips attestation': lambda w: w['jobs']['attach-sbom'].update(steps=[
                s for s in w['jobs']['attach-sbom']['steps'] if 'attest' not in s.get('uses', '')]),
            'attach before packaging': lambda w: w['jobs']['attach-sbom'].update(needs=['check-tag']),
            'attach runs a python shell': lambda w: w['jobs']['attach-sbom']['steps'][0].update(shell='python {0}'),
            'attach runs sh': lambda w: w['jobs']['attach-sbom']['steps'].insert(0, {'run': 'sh x'}),
            'attach attests a wider path': lambda w: next(
                s for s in w['jobs']['attach-sbom']['steps'] if 'attest' in s.get('uses', ''))['with'].update(
                {'subject-path': '${{ runner.temp }}/leg/**'}),
            'attach skips the digest check': lambda w: w['jobs']['attach-sbom'].update(steps=[
                s for s in w['jobs']['attach-sbom']['steps'] if 'unchanged' not in s.get('name', '')]),
            'attach in a container': lambda w: w['jobs']['attach-sbom'].update(container='node:24'),
            'workflow run defaults': lambda w: w.update(defaults={'run': {'shell': 'python {0}'}}),
            'digests job dropped': lambda w: w['jobs'].pop('leg-digests'),
            'scanner before digests': lambda w: w['jobs']['sbom'].update(needs=['check-tag', 'release-build']),
            'digests job runs a tool': lambda w: w['jobs']['leg-digests']['steps'].append({'run': 'npx x'}),
            'attach writes contents': lambda w: w['jobs']['attach-sbom']['permissions'].update(contents='write'),
        }
        for label, mutate in mutations.items():
            with self.subTest(label=label), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                copy_inputs(root)
                path = root / '.github/workflows/release.yml'
                workflow = yaml.load(path.read_text(), Loader=yaml.BaseLoader)
                mutate(workflow)
                path.write_text(yaml.safe_dump(workflow))
                with self.assertRaises(ValueError):
                    unsigned.verify(root)

    def test_rejects_pull_request_target_checkout_weakening(self):
        def checkout(w, job='classify-data'):
            return next(s for s in w['jobs'][job]['steps'] if 'actions/checkout@' in s.get('uses', ''))
        cases = {
            'classify-release-comment.yml': {
                'PR-head ref': lambda w: checkout(w)['with'].update(ref='${{ github.event.pull_request.head.sha }}'),
                'event base ref': lambda w: checkout(w)['with'].update(ref='${{ github.event.pull_request.base.sha }}'),
                'kept credentials': lambda w: checkout(w)['with'].update({'persist-credentials': 'true'}),
                'other repository': lambda w: checkout(w)['with'].update(repository='fork/Desktop'),
                'fork gate dropped': lambda w: w['jobs']['classify-data'].update({'if': "github.repository == 'Concord-Voice/Desktop'"}),
                'contents write': lambda w: w['jobs']['classify-data'].update(permissions={'contents': 'write'}),
                'extra trigger': lambda w: w['on'].update(pull_request={}),
                'any branch': lambda w: w['on']['pull_request_target'].pop('branches'),
                'materialized head': lambda w: w['jobs']['classify-data']['steps'].append({'run': 'git checkout "$HEAD_SHA"'}),
            },
            'workflow-validate.yml': {
                'PR-head ref': lambda w: checkout(w, 'analyze-changed-workflows')['with'].update(ref='${{ github.event.pull_request.head.sha }}'),
            },
        }
        for name, mutations in cases.items():
            for label, mutate in mutations.items():
                with self.subTest(workflow=name, label=label), tempfile.TemporaryDirectory() as directory:
                    root = pathlib.Path(directory)
                    copy_inputs(root)
                    path = root / '.github/workflows' / name
                    workflow = yaml.load(path.read_text(), Loader=yaml.BaseLoader)
                    mutate(workflow)
                    path.write_text(yaml.safe_dump(workflow))
                    with self.assertRaisesRegex(ValueError, name):
                        unsigned.verify(root)

if __name__ == '__main__':
    unittest.main()
