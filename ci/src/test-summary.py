#!/usr/bin/env python3
"""Summarize existing JUnit XML reports using only Python's standard library."""
import os
import json
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path


def clean(value):
    return ' '.join(str(value).split())


def report_paths(builder):
    if builder == 'npm':
        yield from sorted(Path('target/tests').rglob('junit*.xml'))
        return
    # Prefer native Maven reports to copies in a custom test-reports directory.
    directories = defaultdict(list)
    for root, dirs, _ in os.walk('.'):
        dirs[:] = [name for name in dirs if name not in {'.git', 'node_modules'}]
        path = Path(root)
        if path.name in {'surefire-reports', 'failsafe-reports', 'test-reports'}:
            directories[path.parent].append(path)
            dirs[:] = []
    for paths in directories.values():
        native = [path for path in paths if path.name != 'test-reports']
        for path in native or paths:
            yield from sorted(path.glob('TEST-*.xml'))


def summarize(builder):
    totals = defaultdict(lambda: [0, 0, 0, 0])
    failed = []
    seen = set()
    unreadable = 0
    for path in report_paths(builder):
        resolved = path.resolve()
        if resolved in seen:
            continue
        seen.add(resolved)
        try:
            root = ET.parse(path).getroot()
        except (OSError, ET.ParseError) as error:
            print(f'  Cannot read {clean(path)}: {clean(error)}')
            unreadable += 1
            continue
        group = str(path.parent) if builder == 'maven' else ('Cypress' if 'cypress' in path.parts else 'Unit tests' if 'unit' in path.parts else str(path.parent))
        # Count actual test cases, not aggregate attributes of nested suites.
        for case in root.iter('testcase'):
            counts = totals[group]
            counts[0] += 1
            for index, tag in enumerate(('failure', 'error', 'skipped'), 1):
                if case.find(tag) is not None:
                    counts[index] += 1
                    if tag != 'skipped':
                        failed.append(f'{group}: {case.get("classname", "")}.{case.get("name", "")} ({tag})')
    lines = ['Results from available JUnit reports (not a replacement for the test exit status).']
    if not totals:
        lines.append('No supported JUnit test cases found.')
    else:
        for group, (tests, failures, errors, skipped) in sorted(totals.items()):
            lines.append(f'{group}: {tests} tests, {failures} failures, {errors} errors, {skipped} skipped')
        tests, failures, errors, skipped = (sum(row[i] for row in totals.values()) for i in range(4))
        lines.append(f'Total: {tests} tests, {failures} failures, {errors} errors, {skipped} skipped')
        lines.extend(f'❌ {name}' for name in failed[:30])
        if len(failed) > 30:
            lines.append(f'{len(failed) - 30} additional failure/error entries; see the test reports.')
    if unreadable:
        lines.append(f'Warning: {unreadable} unreadable report(s); totals may be incomplete.')
    if builder == 'npm' and Path('dist').is_dir():
        size = sum(path.stat().st_size for path in Path('dist').rglob('*') if path.is_file() and not path.is_symlink())
        lines.append(f'dist: {size / 1048576:.1f} MiB')
    return [clean(line) for line in lines]


def badge_metrics(builder):
    groups = {name: dict(total=0, passed=0, failed=0, errors=0, skipped=0, reports=0, unreadable=0)
              for name in ('unit', 'integration')}
    seen = set()
    for path in report_paths(builder):
        if builder == 'maven':
            category = {'surefire-reports': 'unit', 'failsafe-reports': 'integration'}.get(path.parent.name)
        else:
            category = 'unit' if 'unit' in path.parts else 'integration' if 'cypress' in path.parts else None
        if not category or path.resolve() in seen:
            continue
        seen.add(path.resolve())
        counts = groups[category]
        try:
            root = ET.parse(path).getroot()
            if root.tag not in ('testsuite', 'testsuites'):
                raise ValueError('Not a JUnit report')
        except (OSError, ET.ParseError, ValueError):
            counts['unreadable'] += 1
            continue
        counts['reports'] += 1
        for case in root.iter('testcase'):
            counts['total'] += 1
            result = next((key for tag, key in [('error', 'errors'), ('failure', 'failed'), ('skipped', 'skipped')]
                           if case.find(tag) is not None), 'passed')
            counts[result] += 1
    for name, counts in groups.items():
        counts['outcome'] = os.environ.get(f'{name.upper()}_OUTCOME', '')
    return groups


if __name__ == '__main__':
    if '--badge-metrics' in sys.argv:
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
            output.write('test_metrics=' + json.dumps(badge_metrics(sys.argv[1]), separators=(',', ':')) + '\n')
        sys.exit(0)
    lines = summarize(sys.argv[1])
    for line in lines:
        print(f'  {line}')
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as output:
            output.write('\n## Test report summary\n\n' + '\n'.join(f'    {line}' for line in lines) + '\n\n')
