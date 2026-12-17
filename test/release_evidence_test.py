import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location('release_evidence', Path(__file__).resolve().parents[1] / 'ci/src/release-evidence.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ReleaseEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.config = {'builder': 'maven', 'release': {'evidence': {'enabled': True, 'branches': ['main']}},
                       'security': {}, 'docker': {'images': []}, 'helm': {'charts': []}}
        self.env = {'CI_CONFIG': json.dumps(self.config), 'RUNNER_TEMP': self.temp.name,
                    'GITHUB_REPOSITORY': 'bruxless/sample', 'GITHUB_SHA': 'a' * 40,
                    'GITHUB_REF_NAME': 'main', 'GITHUB_REF_TYPE': 'branch', 'CI_RELEASE_ENABLED': 'true', 'PROJECT_VERSION': '1.2.3', 'GITHUB_RUN_ID': '123',
                    'GITHUB_RUN_ATTEMPT': '1', 'EVIDENCE_RESULTS': json.dumps({
                        'initialize': {'result': 'success', 'outputs': {'secret': 'secret-value'}},
                        'maven-build': {'result': 'success', 'outputs': {'test_metrics': '{"unit":{"total":2}}'}}})}
        self.report('build-metadata/build-metadata.json', json.dumps({'gitSha': self.env['GITHUB_SHA'],
                    'builder': 'maven', 'project': {'version': '1.2.3'}}))

    def put(self, name, value):
        path = self.root / 'ci-transfer' / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value)
        return path

    def report(self, name, value):
        return self.put('reports/' + name, value)

    def test_archive_inventory_and_checksums(self):
        xml = '<testsuite tests="1"><properties><property name="key" value="secret-value"/></properties><testcase name="test"><failure>secret-value</failure></testcase><system-out>secret-value</system-out></testsuite>'
        self.put('evidence-tests/build-test-reports/mod/target/test-reports/TEST-example.SampleTest.xml', xml)
        self.put('evidence-tests/build-test-reports/mod/target/test-reports/TEST-example.SampleIT.xml', xml)
        self.put('evidence-tests/build-test-reports/mod/target/test-reports/TEST-broken.xml', '<bad')
        self.report('release-build-quality/scan.sarif', '{}')
        self.report('release-build-quality/log.txt', 'secret-value')
        self.report('release-docker-quality/docker-sbom-service.json', '{}')
        self.report('release-docker-quality/docker-syft-sbom-service.json', '{}')
        path, manifest = module.create_evidence(self.env)
        self.assertEqual(manifest['inventory']['testReports'], {'unit': 1, 'integration': 1, 'unclassified': 0})
        self.assertEqual(manifest['unreadableTestReports'], 1)
        self.assertEqual(manifest['registryPublication'], 'not requested')
        with ZipFile(path) as archive:
            self.assertIn('security/build/scan.sarif', archive.namelist())
            self.assertIn('sbom/docker/docker-sbom-service.json', archive.namelist())
            self.assertIn('sbom/docker/docker-syft-sbom-service.json', archive.namelist())
            for name in archive.namelist():
                self.assertNotIn(b'secret-value', archive.read(name))
            checksums = archive.read('checksums.sha256').decode().splitlines()
            self.assertEqual(len(checksums), len(archive.namelist()) - 1)
            for line in checksums:
                digest, name = line.split('  ', 1)
                self.assertEqual(hashlib.sha256(archive.read(name)).hexdigest(), digest)
        self.assertEqual(module.verify_evidence(path), manifest)
        retry, _ = module.create_evidence({**self.env, 'GITHUB_RUN_ATTEMPT': '2'})
        self.assertNotEqual(path, retry)

    def test_rejects_bad_identity_and_missing_publication(self):
        with self.assertRaisesRegex(ValueError, 'metadata mismatch'):
            module.create_evidence({**self.env, 'GITHUB_SHA': 'b' * 40})
        self.config['docker']['images'] = [{'name': 'service', 'publish': True}]
        self.config['helm']['charts'] = [{'name': 'chart', 'publish': True}]
        self.env['CI_REGISTRY_PUBLICATION'] = 'true'
        self.env['CI_CONFIG'] = json.dumps(self.config)
        with self.assertRaisesRegex(ValueError, 'publication record is missing'):
            module.create_evidence(self.env)
        publication = dict(repository=self.env['GITHUB_REPOSITORY'], gitSha=self.env['GITHUB_SHA'],
                           version=self.env['PROJECT_VERSION'], runId='123', runAttempt=1,
                           images=[{'name': 'service', 'repository': 'registry.invalid/service',
                                    'digest': 'sha256:' + 'b' * 64,
                                    'sbom': {'file': 'docker-sbom-service.json',
                                             'sha256': hashlib.sha256(b'{}').hexdigest()}}],
                           charts=[{'name': 'chart', 'repository': 'registry.invalid/chart',
                                    'digest': 'sha256:' + 'c' * 64, 'file': 'chart-1.2.3.tgz',
                                    'sha256': 'd' * 64}])
        publication_data = json.dumps(publication)
        self.report('release-publication/publication.json', publication_data)
        self.report('release-docker-quality/docker-sbom-service.json', '{}')
        self.report('release-publication/subjects.sha256',
                    'b' * 64 + '  registry.invalid/service\n' +
                    'c' * 64 + '  registry.invalid/chart\n' +
                    hashlib.sha256(publication_data.encode()).hexdigest() + '  publication.json\n')
        path, manifest = module.create_evidence(self.env)
        self.assertEqual(module.verify_evidence(path), manifest)
        self.report('release-publication/publication.json', json.dumps({**publication, 'charts': []}))
        with self.assertRaisesRegex(ValueError, 'Incomplete registry publication: charts'):
            module.create_evidence(self.env)
        self.report('release-publication/publication.json', publication_data)
        self.report('release-docker-quality/docker-sbom-service.json', '{"changed": true}')
        path, _ = module.create_evidence(self.env)
        with self.assertRaisesRegex(ValueError, 'SBOM checksum mismatch'):
            module.verify_evidence(path)
        self.assertEqual(manifest['registryPublication'], 'recorded')
        with self.assertRaisesRegex(ValueError, 'publication identity mismatch'):
            module.create_evidence({**self.env, 'GITHUB_RUN_ATTEMPT': '2'})

    def test_verifier_rejects_tampered_and_extra_members(self):
        path, _ = module.create_evidence(self.env)
        with ZipFile(path) as archive:
            entries = {name: archive.read(name) for name in archive.namelist()}
        for name, data, expected in [
            ('metrics.json', b'{}', 'Checksum mismatch'),
            ('extra.txt', b'not covered', 'Checksum inventory mismatch'),
            ('../unsafe', b'unsafe', 'Unsafe ZIP member')]:
            with self.subTest(name=name):
                target = self.root / 'tampered.zip'
                with ZipFile(target, 'w') as archive:
                    for member, content in {**entries, name: data}.items():
                        archive.writestr(member, content)
                with self.assertRaisesRegex(ValueError, expected):
                    module.verify_evidence(target)

    def test_npm_and_missing_reports(self):
        self.config['builder'] = 'npm'
        self.env['CI_CONFIG'] = json.dumps(self.config)
        self.report('build-metadata/build-metadata.json', json.dumps({'builder': 'npm', 'gitSha': self.env['GITHUB_SHA'], 'project': {'version': '1.2.3'}}))
        _, manifest = module.create_evidence(self.env)
        self.assertEqual(sum(manifest['inventory']['testReports'].values()), 0)
        self.assertFalse(manifest['metricsAvailability']['tests'])
        self.put('evidence-tests/build-test-reports/target/tests/unit/junit.xml', '<testsuites/>')
        self.put('evidence-tests/build-test-reports/target/tests/cypress/junit-1.xml', '<testsuite/>')
        _, manifest = module.create_evidence(self.env)
        self.assertEqual(manifest['inventory']['testReports'], {'unit': 1, 'integration': 1, 'unclassified': 0})
        with self.assertRaisesRegex(ValueError, 'non-SNAPSHOT for release'):
            module.create_evidence({**self.env, 'PROJECT_VERSION': '1.2.3-SNAPSHOT'})

    def test_selects_branches_and_accepts_snapshot_only_for_non_release(self):
        for ref, ref_type in [('develop', 'branch'), ('main/1', 'branch'), ('MAIN', 'branch'), ('main', 'tag')]:
            with self.assertRaisesRegex(ValueError, 'disabled for this ref'):
                module.create_evidence({**self.env, 'GITHUB_REF_NAME': ref, 'GITHUB_REF_TYPE': ref_type})
        self.config['release']['evidence']['branches'].append('develop')
        self.config['docker']['images'] = [{'publish': True}]
        version = '1.2.3-SNAPSHOT-123-1'
        self.report('build-metadata/build-metadata.json', json.dumps({'builder': 'maven', 'gitSha': self.env['GITHUB_SHA'], 'project': {'version': version}}))
        _, manifest = module.create_evidence({**self.env, 'CI_CONFIG': json.dumps(self.config),
                                             'GITHUB_REF_NAME': 'develop', 'CI_RELEASE_ENABLED': 'false',
                                             'CI_REGISTRY_PUBLICATION': 'false', 'PROJECT_VERSION': version})
        self.assertFalse(manifest['githubReleaseRequested'])
        self.assertEqual(manifest['registryPublication'], 'not requested')


if __name__ == '__main__':
    unittest.main()
