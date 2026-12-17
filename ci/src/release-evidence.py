#!/usr/bin/env python3
"""Package selected release reports without executing any project artifacts."""
import hashlib
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


REPORT_GROUPS = {
    'release-build-quality': 'security/build',
    'release-docker-lint': 'security/hadolint',
    'release-docker-quality': 'security/docker',
    'release-helm-quality': 'security/helm',
    'release-build-sbom': 'sbom/dependencies',
    'release-publication': 'publication',
}
OUTCOMES = {'success', 'failure', 'cancelled', 'skipped'}


def read_object(value):
    try:
        result = json.loads(value)
        return result if isinstance(result, dict) else None
    except (ValueError, TypeError):
        return None


def files(directory):
    if directory.is_dir() and not directory.is_symlink():
        for path in sorted(directory.rglob('*')):
            if path.is_file() and not any(p.is_symlink() for p in (path, *path.parents) if p != directory.parent):
                yield path


def json_bytes(value):
    return (json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + '\n').encode()


def junit_report(path):
    """Retain test names, durations and outcomes, not properties or diagnostic text."""
    root = ET.parse(path).getroot()
    if root.tag not in ('testsuite', 'testsuites'):
        return None

    attributes = {
        'testsuite': ('name', 'tests', 'failures', 'errors', 'skipped', 'time'),
        'testsuites': ('name', 'tests', 'failures', 'errors', 'skipped', 'time'),
        'testcase': ('name', 'classname', 'time'),
        'failure': (), 'error': (), 'skipped': (),
    }

    def copy(node):
        result = ET.Element(node.tag, {key: node.attrib[key] for key in attributes[node.tag] if key in node.attrib})
        for child in node:
            if child.tag in attributes:
                result.append(copy(child))
        return result

    return ET.tostring(copy(root), encoding='utf-8', xml_declaration=True)


def collect_results(jobs, builder):
    """Store only the known reporting outputs, never raw config or arbitrary job outputs."""
    build = jobs.get(f'{builder}-build', {}).get('outputs', {})
    quality = jobs.get(f'{builder}-quality', {}).get('outputs', {})
    job_results = {name: job['result'] for name, job in jobs.items()
                   if name in ('initialize', f'{builder}-build', f'{builder}-quality',
                               'docker-build', 'docker-quality', 'helm-build', 'helm-quality')
                   and job.get('result') in OUTCOMES}
    scans = {}
    for target, job in [('dependencies', f'{builder}-quality'), ('docker', 'docker-quality'), ('helm', 'helm-quality')]:
        outputs = jobs.get(job, {}).get('outputs', {})
        scans[target] = {'outcome': outputs.get('scan_outcome') or None,
                         'metrics': read_object(outputs.get('scan_metrics'))}
    return {
        'jobs': job_results,
        'tests': read_object(build.get('test_metrics')),
        'sonar': {'outcome': quality.get('sonar_outcome') or None,
                  'qualityGate': quality.get('gate_status') or None,
                  'metrics': read_object(quality.get('sonar_metrics'))},
        'scans': scans,
        'hadolint': jobs.get('docker-build', {}).get('outputs', {}).get('lint_outcome') or None,
        'eslint': quality.get('eslint_outcome') or None,
    }


def create_evidence(env):
    config = json.loads(env['CI_CONFIG'])
    evidence = config['release']['evidence']
    if not evidence['enabled'] or env.get('GITHUB_REF_TYPE') != 'branch' or env['GITHUB_REF_NAME'] not in evidence['branches']:
        raise ValueError('Release evidence is disabled for this ref')
    is_release = env.get('CI_RELEASE_ENABLED') == 'true'
    registry_requested = env.get('CI_REGISTRY_PUBLICATION') == 'true'
    version = env['PROJECT_VERSION']
    if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]*', version) or (is_release and 'SNAPSHOT' in version.upper()):
        raise ValueError('Expected a valid build version (non-SNAPSHOT for release)')
    repo = env['GITHUB_REPOSITORY']
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repo):
        raise ValueError('Invalid repository name')
    run, attempt = env['GITHUB_RUN_ID'], env['GITHUB_RUN_ATTEMPT']
    if not run.isdigit() or not attempt.isdigit():
        raise ValueError('Invalid run identity')
    temp = Path(env['RUNNER_TEMP'])
    reports = temp / 'ci-transfer' / 'reports'
    metadata = json.loads((reports / 'build-metadata/build-metadata.json').read_text())
    if (metadata['gitSha'], metadata['project']['version'], metadata['builder']) != (
            env['GITHUB_SHA'], version, config['builder']):
        raise ValueError('Release evidence metadata mismatch')

    output = temp / 'ci-evidence'
    output.mkdir(exist_ok=True)
    archive_path = output / f'{repo.split("/")[-1]}-{version}-evidence-{run}-{attempt}.zip'
    metrics = collect_results(json.loads(env['EVIDENCE_RESULTS']), config['builder'])
    inventory = {key: 0 for key in REPORT_GROUPS}
    inventory['testReports'] = {'unit': 0, 'integration': 0, 'unclassified': 0}
    unreadable = 0
    hashes = {}
    publication = None
    publication_path = reports / 'release-publication/publication.json'
    if publication_path.is_file():
        publication = json.loads(publication_path.read_text())
        if (publication.get('repository'), publication.get('gitSha'), publication.get('version'),
                str(publication.get('runId')), str(publication.get('runAttempt'))) != (
                repo, env['GITHUB_SHA'], version, run, attempt):
            raise ValueError('Release evidence publication identity mismatch')
        for item in publication['images'] + publication['charts']:
            if not re.fullmatch(r'sha256:[a-f0-9]{64}', item['digest']):
                raise ValueError('Invalid publication digest')
        if registry_requested:
            for field, expected in (
                    ('images', [image['name'] for image in config['docker']['images'] if image['publish']]),
                    ('charts', [chart['name'] for chart in config['helm']['charts'] if chart['publish']])):
                if sorted(item['name'] for item in publication[field]) != sorted(expected):
                    raise ValueError(f'Incomplete registry publication: {field}')
    elif registry_requested:
        raise ValueError('Expected registry publication record is missing')

    with ZipFile(archive_path, 'w', compression=ZIP_DEFLATED, compresslevel=6) as archive:
        def add(name, data):
            if name in hashes:
                raise ValueError('Duplicate evidence path')
            archive.writestr(name, data)
            hashes[name] = hashlib.sha256(data).hexdigest()

        add('build-metadata.json', json_bytes(metadata))
        add('metrics.json', json_bytes(metrics))
        add('quality/sonar.json', json_bytes(metrics['sonar']))
        for artifact, destination in REPORT_GROUPS.items():
            source = reports / artifact
            for path in files(source):
                relative = path.relative_to(source).as_posix()
                if artifact == 'release-docker-quality' and path.name.startswith(('docker-sbom-', 'docker-syft-sbom-')) and path.suffix == '.json':
                    folder = 'sbom/docker'
                else:
                    folder = destination
                allowed = (path.suffix == '.sarif' or
                           (artifact == 'release-build-sbom' and path.name.startswith('bom.') and path.suffix in ('.xml', '.json')) or
                           (artifact == 'release-docker-quality' and path.name.startswith(('docker-sbom-', 'docker-syft-sbom-')) and path.suffix == '.json') or
                           (artifact == 'release-publication' and path.name in ('publication.json', 'subjects.sha256')))
                if allowed:
                    add(f'{folder}/{relative}', path.read_bytes())
                    inventory[artifact] += 1
        test_root = temp / 'ci-transfer' / 'evidence-tests'
        for path in files(test_root):
            if path.suffix != '.xml' or not path.name.startswith(('TEST-', 'junit')):
                continue
            try:
                data = junit_report(path)
            except (OSError, ET.ParseError):
                unreadable += 1
                continue
            if data is None:
                unreadable += 1
                continue
            parts = path.relative_to(test_root).parts
            if config['builder'] == 'npm':
                group = 'unit' if 'unit' in parts else 'integration' if 'cypress' in parts else 'unclassified'
            else:
                test_name = path.stem.removeprefix('TEST-').rsplit('.', 1)[-1]
                group = ('integration' if 'failsafe-reports' in parts else
                         'unit' if 'surefire-reports' in parts else
                         'integration' if test_name.endswith(('IT', 'ITCase')) or test_name.startswith('IT') else
                         'unit' if test_name.endswith(('Test', 'Tests', 'TestCase')) or test_name.startswith('Test') else
                         'unclassified')
            add(f'tests/{group}/{path.relative_to(test_root).as_posix()}', data)
            inventory['testReports'][group] += 1

        manifest = {
            'schemaVersion': 1, 'repository': repo, 'version': version, 'commit': env['GITHUB_SHA'],
            'branch': env['GITHUB_REF_NAME'], 'builder': config['builder'], 'runId': run,
            'runNumber': env.get('GITHUB_RUN_NUMBER'), 'runAttempt': int(attempt),
            'runUrl': f'{env.get("GITHUB_SERVER_URL", "https://github.com")}/{repo}/actions/runs/{run}',
            'workflow': env.get('CI_WORKFLOW_REF'), 'generatedAt': datetime.now(timezone.utc).isoformat(),
            'stage': 'before GitHub release publication' if is_release else 'after successful upstream checks',
            'securityPolicy': config['security'],
            'registryPublication': 'recorded' if publication else 'not requested',
            'githubReleaseRequested': is_release,
            'inventory': inventory, 'testReportDownload': env.get('EVIDENCE_TEST_DOWNLOAD'),
            'unreadableTestReports': unreadable,
            'metricsAvailability': {'tests': metrics['tests'] is not None, 'sonar': metrics['sonar']['metrics'] is not None},
            'notes': ['Zero inventory means no file retained, not zero findings.',
                      'Upstream artifacts and outputs may be reused from an earlier attempt of this same run.',
                      'JUnit logs, properties and failure text are omitted; test names and selected reports may contain project data.',
                      'Checksums detect content changes but are not a digital signature. Finalize has not run yet.'],
        }
        add('release.json', json_bytes(manifest))
        archive.writestr('checksums.sha256', ''.join(f'{digest}  {name}\n' for name, digest in sorted(hashes.items())))
    return archive_path, manifest


def verify_evidence(path):
    """Check all ZIP members and their internal identity without extracting files."""
    with ZipFile(path) as archive:
        names = archive.namelist()
        if len(set(names)) != len(names):
            raise ValueError('Duplicate ZIP member')
        for name in names:
            if (not name or name.startswith('/') or '\\' in name or
                    any(part in ('', '.', '..') for part in name.split('/')) or
                    any(ord(char) < 32 or ord(char) == 127 for char in name)):
                raise ValueError('Unsafe ZIP member name')
        required = {'checksums.sha256', 'release.json', 'build-metadata.json',
                    'metrics.json', 'quality/sonar.json'}
        if not required.issubset(names):
            raise ValueError('Missing required evidence members')
        hashes = {}
        for line in archive.read('checksums.sha256').decode().splitlines():
            match = re.fullmatch(r'([a-f0-9]{64})  (.+)', line)
            if not match or match[2] in hashes:
                raise ValueError('Invalid or duplicate checksum entry')
            hashes[match[2]] = match[1]
        if set(hashes) != set(names) - {'checksums.sha256'}:
            raise ValueError('Checksum inventory mismatch')
        for name, expected in hashes.items():
            digest = hashlib.sha256()
            with archive.open(name) as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            if digest.hexdigest() != expected:
                raise ValueError(f'Checksum mismatch: {name}')
        manifest = json.loads(archive.read('release.json'))
        metadata = json.loads(archive.read('build-metadata.json'))
        if (manifest.get('schemaVersion') != 1 or
                (manifest['commit'], manifest['version'], manifest['builder']) !=
                (metadata['gitSha'], metadata['project']['version'], metadata['builder'])):
            raise ValueError('Evidence metadata mismatch')
        publication_name = 'publication/publication.json'
        if manifest['registryPublication'] == 'recorded':
            if publication_name not in hashes or 'publication/subjects.sha256' not in hashes:
                raise ValueError('Missing publication provenance members')
            publication = json.loads(archive.read(publication_name))
            if (publication['repository'], publication['gitSha'], publication['version'],
                    str(publication['runId']), str(publication['runAttempt'])) != (
                    manifest['repository'], manifest['commit'], manifest['version'],
                    str(manifest['runId']), str(manifest['runAttempt'])):
                raise ValueError('Publication identity mismatch')
            subjects = []
            for item in publication['images'] + publication['charts']:
                if not re.fullmatch(r'sha256:[a-f0-9]{64}', item['digest']):
                    raise ValueError('Invalid registry digest')
                subjects.append(f'{item["digest"][7:]}  {item["repository"]}')
            subjects.append(f'{hashes[publication_name]}  publication.json')
            if sorted(subjects) != sorted(archive.read('publication/subjects.sha256').decode().splitlines()):
                raise ValueError('Publication subjects mismatch')
            for image in publication['images']:
                sbom = image.get('sbom')
                if sbom and hashes.get(f'sbom/docker/{sbom["file"]}') != sbom['sha256']:
                    raise ValueError('Published Docker SBOM checksum mismatch')
            for chart in publication['charts']:
                if not re.fullmatch(r'[a-f0-9]{64}', chart['sha256']):
                    raise ValueError('Invalid Helm archive checksum')
        elif manifest['registryPublication'] != 'not requested' or publication_name in hashes:
            raise ValueError('Unexpected publication record')
        return manifest


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--verify':
        verified = verify_evidence(sys.argv[2])
        print(f'Evidence verified: {verified["repository"]} {verified["version"]} / run {verified["runId"]}')
        sys.exit(0)
    if len(sys.argv) != 1:
        sys.exit('Usage: release-evidence.py [--verify ARCHIVE]')
    path, manifest = create_evidence(os.environ)
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
        output.write(f'archive={path}\n')
    message = (f'## Build evidence\n\n- Archive: `{path.name}`\n'
               f'- JUnit reports: {sum(manifest["inventory"]["testReports"].values())}\n'
               f'- Unreadable test reports: {manifest["unreadableTestReports"]}\n'
               '- Missing reports remain visible in release.json; no final pipeline status is claimed.\n\n')
    print(message)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
            summary.write(message)
