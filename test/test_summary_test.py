"""Regression tests for the actual shared JUnit collector."""
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'ci/src/test-summary.py'
SPEC = importlib.util.spec_from_file_location('test_summary', SOURCE)
collector = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(collector)


class TestSummary(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        previous = os.getcwd()
        os.chdir(self.temp.name)
        self.addCleanup(os.chdir, previous)

    def report(self, path, body='<testcase name="ok"/>'):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f'<testsuite>{body}</testsuite>', encoding='utf-8')

    def test_shared_reports_and_empty_native_failsafe_directory(self):
        self.report('api/target/test-reports/TEST-example.ApiTest.xml')
        self.report('service/target/test-reports/TEST-example.ServiceTest.xml', '<testcase/><testcase><skipped/></testcase>')
        self.report('service/target/test-reports/TEST-example.ServiceIT.xml')
        Path('service/target/failsafe-reports').mkdir()
        Path('service/target/failsafe-reports/failsafe-summary.xml').write_text('<failsafe-summary/>')
        result = collector.badge_metrics('maven')
        self.assertEqual(result['unit']['total'], 3)
        self.assertEqual(result['unit']['passed'], 2)
        self.assertEqual(result['integration']['total'], 1)

    def test_native_copy_is_not_counted_twice(self):
        self.report('service/target/surefire-reports/TEST-example.ServiceTest.xml')
        self.report('service/target/test-reports/TEST-example.ServiceTest.xml')
        result = collector.badge_metrics('maven')
        self.assertEqual(result['unit']['total'], 1)
        self.assertEqual(result['unit']['reports'], 1)

    def test_npm_and_unreadable_reports(self):
        self.report('target/tests/unit/junit.xml', '<testcase><failure/></testcase>')
        self.report('target/tests/cypress/junit-a.xml')
        Path('target/tests/cypress/junit-b.xml').write_text('invalid')
        result = collector.badge_metrics('npm')
        self.assertEqual(result['unit']['failed'], 1)
        self.assertEqual(result['integration']['passed'], 1)
        self.assertEqual(result['integration']['unreadable'], 1)

    def test_snapshots_do_not_count_repeated_unit_tests(self):
        import json
        unit = collector.empty_metrics() | {'total': 4, 'passed': 3, 'skipped': 1, 'reports': 1}
        integration = collector.empty_metrics() | {'total': 2, 'passed': 1, 'failed': 1, 'reports': 1}
        with patch.dict(os.environ, {'UNIT_METRICS': json.dumps({'unit': unit}), 'INTEGRATION_METRICS': json.dumps({'unit': unit, 'integration': integration}), 'UNIT_OUTCOME': 'success', 'INTEGRATION_OUTCOME': 'failure'}):
            result = collector.merge_badge_metrics()
        self.assertEqual(result['unit']['total'], 4)
        self.assertEqual(result['integration']['failed'], 1)
        self.assertEqual(result['integration']['outcome'], 'failure')


if __name__ == '__main__':
    unittest.main()
