import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gateDisplay } from '../ci/src/sonar-gate.js';
import { renderBadge } from '../ci/src/badges.js';

const root = resolve('target/quality');
const directory = resolve(root, 'badges');
mkdirSync(directory, { recursive: true });
const read = file => {
    try { return JSON.parse(readFileSync(resolve(root, file), 'utf8')); }
    catch { return null; }
};
const badge = (label, value, color) => ({ label, value, color });
const status = (label, outcome) => badge(label, outcome === 'success' ? 'Passed' : outcome === 'failure' ? 'Failed' : 'Not run',
    outcome === 'success' ? 'green' : outcome === 'failure' ? 'red' : 'gray');
const coverage = (label, pct) => Number.isFinite(pct)
    ? badge(label, `${pct.toFixed(1)}%`, pct >= 80 ? 'green' : 'orange')
    : badge(label, 'Unknown', 'gray');
const js = read('vitest.json');
const checks = [
    ['workflows', 'Workflow lint', process.env.WORKFLOW_LINT],
    ['eslint', 'ESLint', process.env.JS_LINT],
    ['ruff', 'Ruff', process.env.PY_LINT],
    ['unit-tests', 'JS tests', process.env.JS_TESTS],
    ['python-tests', 'Python tests', process.env.PY_TESTS],
    ['release-tests', 'Release tests', process.env.RELEASE_TESTS],
    ['sonar', 'SonarCloud', process.env.SONAR_SCAN],
    ['quality-gate', 'Quality Gate', process.env.SONAR_GATE],
    ['sbom', 'npm SBOMs', process.env.SBOM],
    ['python-sbom', 'Python SBOM', process.env.PY_SBOM]
];
const badges = Object.fromEntries(checks.map(([name, label, outcome]) => [name, status(label, outcome)]));
if (process.env.SONAR_GATE_STATUS) {
    const [value, color] = gateDisplay(process.env.SONAR_GATE_STATUS);
    badges['quality-gate'] = badge('Quality Gate', value, color);
}
if (Number.isInteger(js?.numTotalTests) && Number.isInteger(js?.numPassedTests)) {
    badges['unit-tests'].value = `${js.numPassedTests}/${js.numTotalTests}${process.env.JS_TESTS !== 'success' ? ' (' + badges['unit-tests'].value + ')' : ''}`;
}
badges['js-coverage'] = coverage('JS Coverage', read('coverage/js/coverage-summary.json')?.total?.lines?.pct);
badges['python-coverage'] = coverage('Python Coverage', read('coverage/python/coverage.json')?.totals?.percent_covered);
const scan = process.env.TRIVY_SCAN;
let counts;
try { counts = JSON.parse(process.env.SCAN_METRICS || 'null'); } catch { counts = null; }
badges.trivy = status('Trivy Dependencies', scan);
if (scan === 'success' && counts?.targets === 3 && !counts.errors) {
    const total = Object.values(counts.counts).reduce((sum, value) => sum + value, 0);
    badges.trivy = badge('Trivy Dependencies', `${total} findings`, total ? 'orange' : 'green');
}
const mandatory = [process.env.WORKFLOW_LINT, process.env.JS_LINT, process.env.PY_LINT, process.env.JS_TESTS, process.env.PY_TESTS, process.env.RELEASE_TESTS, process.env.SBOM, process.env.PY_SBOM, scan];
const failed = [...mandatory, process.env.SONAR_SCAN, process.env.SONAR_GATE, process.env.CHECK_STATUS].includes('failure');
const incomplete = mandatory.some(outcome => outcome !== 'success');
const cancelled = process.env.CHECK_STATUS === 'cancelled';
badges.build = badge('Checks', cancelled ? 'CANCELLED' : failed ? 'FAILED' : incomplete ? 'INCOMPLETE' : 'SUCCESS', cancelled ? 'gray' : failed ? 'red' : incomplete ? 'gray' : 'green');
for (const [name, data] of Object.entries(badges)) writeFileSync(resolve(directory, `${name}.svg`), renderBadge(data));
writeFileSync(resolve(directory, 'metrics.json'), JSON.stringify({ badges }, null, 2) + '\n');
if (process.env.GITHUB_STEP_SUMMARY) {
    const icons = { green: '🟢', orange: '🟠', red: '🔴', gray: '⚪' };
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n## Framework quality checks\n\n| Indicator | Result |\n| --- | --- |\n' +
        Object.values(badges).map(b => `| ${b.label} | ${icons[b.color]} **${b.value}** |`).join('\n') + '\n\n');
}
