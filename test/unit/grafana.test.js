import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { it } from 'vitest';
import { collectMetrics } from '../../ci/src/metrics.js';

const dashboard = JSON.parse(readFileSync(new URL('../../grafana/bruxless-ci-overview.json', import.meta.url), 'utf8'));

it('references only metrics emitted by the CI exporter', () => {
    const env = { GITHUB_REPOSITORY: 'bruxless/example', GITHUB_REF_NAME: 'develop', GITHUB_RUN_ID: '49884455168', GITHUB_RUN_NUMBER: '42', GITHUB_RUN_ATTEMPT: '1' };
    const tests = { reports: 1, total: 3, passed: 1, failed: 1, errors: 0, skipped: 1 };
    const sonar = { coverage: 80, new_coverage: 90, new_lines_to_cover: 10, new_uncovered_lines: 1, security_rating: 1, reliability_rating: 1, sqale_rating: 1, sqale_index: 42, duplicated_lines_density: 2, qualityGate: 'OK' };
    const scan = { targets: 1, errors: 0, counts: { UNKNOWN: 0, LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 } };
    const jobs = {
        'maven-build': { result: 'success', outputs: { test_metrics: JSON.stringify({ unit: tests, integration: tests }) } },
        'maven-quality': { result: 'success', outputs: { sonar_metrics: JSON.stringify(sonar), scan_metrics: JSON.stringify(scan) } }
    };
    const performance = { elapsedSeconds: 100, observedJobSeconds: 110, jobs: [{ name: 'Build', seconds: 50, partial: false }] };
    const payload = collectMetrics(env, jobs, { builder: 'maven' }, performance);
    const metricNames = new Set(payload.trim().split('\n').flatMap(line => {
        const [tags, fields] = line.split(' ');
        return fields.split(',').map(field => `${tags.split(',')[0]}_${field.split('=')[0]}`);
    }));
    const costs = JSON.parse(readFileSync(new URL('../../grafana/bruxless-ci-costs.json', import.meta.url), 'utf8'));
    const expressions = [...dashboard.panels, ...costs.panels].flatMap(panel => (panel.targets || []).map(target => target.expr));
    for (const expression of expressions) {
        for (const name of expression.match(/bruxless_ci_\w+/g) || []) assert.ok(metricNames.has(name), `Dashboard references unexported metric ${name}`);
    }
    assert.ok(expressions.length > 0);
});

it('uses unique panel IDs, valid grid bounds and portable Prometheus mapping', () => {
    const panels = dashboard.panels;
    assert.equal(new Set(panels.map(panel => panel.id)).size, panels.length);
    for (const [i, panel] of panels.entries()) {
        const { x, y, w, h } = panel.gridPos;
        assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 24);
        for (const other of panels.slice(i + 1)) {
            const b = other.gridPos;
            assert.ok(x + w <= b.x || b.x + b.w <= x || y + h <= b.y || b.y + b.h <= y, `${panel.title} overlaps ${other.title}`);
        }
        if (panel.type !== 'row') assert.equal(panel.datasource.uid, '${DS_PROMETHEUS}');
    }
    assert.ok(dashboard.__inputs.some(input => input.name === 'DS_PROMETHEUS' && input.pluginId === 'prometheus'));
    assert.deepEqual(dashboard.templating.list.map(variable => variable.name), ['branch', 'builder', 'repository']);
});


it('links all Pipeline columns to the exact run or repository history', () => {
    const tables = dashboard.panels.filter(panel => panel.transformations?.some(t => t.id === 'groupingToMatrix'));
    assert.equal(tables.length, 7);
    assert.ok(!dashboard.panels.some(panel => panel.title === 'Latest linkable GitHub runs'));
    for (const panel of tables) {
        const expression = panel.targets[0].expr;
        assert.match(expression, /bruxless_ci_build_run_id/);
        assert.match(expression, /"actions\/runs\/"/);
        assert.match(expression, /"actions#"/);
        assert.match(expression, /"_github_run_id"/);
        const overrides = panel.fieldConfig.overrides;
        const pipeline = overrides.find(override => override.matcher.options === 'Pipeline');
        const link = pipeline.properties.find(property => property.id === 'links').value[0];
        assert.equal(link.targetBlank, true);
        const extract = panel.transformations.find(t => t.id === 'extractFields');
        assert.equal(extract.options.source, '_github_pipeline');
        const regex = new RegExp(extract.options.regExp.slice(1, -1));
        for (const [route, runId, expected] of [
            ['actions/runs/', 49884455168, 'https://github.com/bruxless/example/actions/runs/49884455168'],
            ['actions#', 0, 'https://github.com/bruxless/example/actions#0']
        ]) {
            for (const name of ['bruxless/example / develop / maven', 'bruxless/example / develop / maven / CI / Build 🧪']) {
                const fields = regex.exec(name + ' | ' + route).groups;
                assert.equal(fields.Pipeline, name);
                fields._github_run_id = runId;
                const actual = link.url.replace(/\$\{__data\.fields\["([^"]+)"\]\}/g, (_, field) => fields[field]);
                assert.equal(actual, expected);
            }
        }
        for (const name of ['_github_pipeline', '_github_repository', '_github_route', '_github_run_id']) {
            const field = overrides.find(override => override.matcher.options === name);
            assert.equal(field.properties.find(property => property.id === 'custom.hidden').value, true);
        }
    }
    for (const other of dashboard.panels.filter(p => ['Coverage history', 'Latest coverage', 'Build elapsed time history', 'Latest elapsed time'].includes(p.title))) {
        assert.ok(other.fieldConfig.defaults.links.some(link => link.url.includes('${__field.labels.repository}')));
    }
});

it('provides a separate compact CI weather dashboard using existing metrics and filters', () => {
    const weather = JSON.parse(readFileSync(new URL('../../grafana/bruxless-ci-weather.json', import.meta.url), 'utf8'));
    assert.notEqual(weather.uid, dashboard.uid);
    assert.deepEqual(weather.templating, dashboard.templating);
    assert.ok(weather.panels.length < dashboard.panels.length / 2);
    assert.equal(weather.panels.filter(p => p.type === 'table').length, 1);
    const knownMetrics = new Set(dashboard.panels.flatMap(p => (p.targets || []).flatMap(t => t.expr.match(/bruxless_ci_\w+/g) || [])));
    assert.equal(new Set(weather.panels.map(p => p.id)).size, weather.panels.length);
    for (const [i, p] of weather.panels.entries()) {
        assert.equal(p.datasource.uid, '${DS_PROMETHEUS}');
        const a = p.gridPos;
        assert.ok(a.x >= 0 && a.y >= 0 && a.w > 0 && a.h > 0 && a.x + a.w <= 24);
        for (const q of weather.panels.slice(i + 1)) {
            const b = q.gridPos;
            assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
        }
        for (const t of p.targets) {
            for (const metric of t.expr.match(/bruxless_ci_\w+/g) || []) assert.ok(knownMetrics.has(metric), metric);
        }
    }
    const tiles = weather.panels.find(p => p.title.startsWith('Build weather'));
    assert.deepEqual(Object.fromEntries(Object.entries(tiles.fieldConfig.defaults.mappings[0].options).map(([k, v]) => [k, v.text])), {'-1': 'CANCELLED', '0': 'FAILED', '1': 'SUCCESS'});
    assert.match(tiles.targets[0].expr, /bruxless_ci_build_success/);
    assert.match(tiles.targets[0].expr, /bruxless_ci_build_cancelled/);
    assert.ok(tiles.fieldConfig.defaults.links[0].url.includes('${__field.labels.repository}'));
    assert.ok(weather.links.some(l => l.url === '/d/bruxless-ci-overview'));
    const table = weather.panels.find(p => p.type === 'table');
    assert.deepEqual(table.fieldConfig.overrides, dashboard.panels.find(p => p.id === table.id).fieldConfig.overrides);
});

it('uses sample sums (not counter increases) for estimated costs, with a configurable rate', () => {
    const costs = JSON.parse(readFileSync(new URL('../../grafana/bruxless-ci-costs.json', import.meta.url), 'utf8'));
    assert.equal(costs.uid, 'bruxless-ci-costs');
    assert.equal(costs.templating.list.find(v => v.name === 'minute_rate').current.value, '0.01');
    assert.equal(costs.templating.list[0].current.value, '$__all');
    assert.equal(new Set(costs.panels.map(p => p.id)).size, costs.panels.length);
    for (const [i, p] of costs.panels.entries()) {
        assert.equal(p.datasource.uid, '${DS_PROMETHEUS}');
        const a = p.gridPos;
        assert.ok(a.x >= 0 && a.y >= 0 && a.w > 0 && a.h > 0 && a.x + a.w <= 24);
        for (const q of costs.panels.slice(i + 1)) {
            const b = q.gridPos;
            assert.ok(a.x+a.w <= b.x || b.x+b.w <= a.x || a.y+a.h <= b.y || b.y+b.h <= a.y);
        }
        for (const t of p.targets) assert.doesNotMatch(t.expr, /increase\(|rate\(/);
        if (p.fieldConfig.defaults.unit === 'currencyUSD') assert.match(p.targets[0].expr, /\/ 60 \* \$\{minute_rate:raw\}/);
    }
});
