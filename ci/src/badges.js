import { appendFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { publicationMetrics } from './publication.js';
import { overallStatus } from './finalize.js';
import { annotation, clean } from './reporting.js';
import { setTimeout as delay } from 'node:timers/promises';

const colors = { green: '#4c1', orange: '#fe7d37', red: '#e05d44', gray: '#9f9f9f', blue: '#007ec6' };
const xml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
const badge = (label, value, color = 'gray') => ({ label, value, color });
const unknown = label => badge(label, 'Unknown');
const parse = value => { try { return JSON.parse(value || 'null'); } catch { return null; } };

/** Generate a compact, dependency-free flat SVG with escaped labels. */
export function renderBadge({ label, value, color }) {
    const width = text => Math.max(34, 16 + [...String(text)].reduce((sum, char) => sum + (/[ilI1.,:| ]/.test(char) ? 4 : /[MW@%]/.test(char) ? 9 : 7), 0));
    const left = width(label);
    const right = width(value);
    const title = xml(`${label}: ${value}`);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${left + right}" height="20" role="img" aria-label="${title}">\n<title>${title}</title><clipPath id="r"><rect width="${left + right}" height="20" rx="3"/></clipPath><g clip-path="url(#r)"><path fill="#555" d="M0 0h${left}v20H0z"/><path fill="${colors[color] ?? colors.gray}" d="M${left} 0h${right}v20H${left}z"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11"><text x="${left / 2}" y="14">${xml(label)}</text><text x="${left + right / 2}" y="14">${xml(value)}</text></g></svg>\n`;
}

export function testBadge(label, data) {
    if (!data) return unknown(label);
    if (data.outcome === 'skipped') return badge(label, 'Not run');
    if (data.outcome === 'cancelled') return badge(label, 'Cancelled');
    const failed = data.outcome === 'failure' || data.failed > 0 || data.errors > 0;
    if (!data.reports || data.unreadable || !data.total) return failed ? badge(label, 'Failed', 'red') : unknown(label);
    const value = `${data.passed}/${data.total}${data.skipped ? ` (${data.skipped} skipped)` : ''}`;
    if (failed) return badge(label, `${value}${data.passed === data.total ? ' (failed)' : ''}`, 'red');
    if (data.outcome !== 'success') return unknown(label);
    return badge(label, value, data.skipped ? 'orange' : 'green');
}

function statusBadge(label, outcome) {
    if (outcome === 'success') return badge(label, 'Passed', 'green');
    if (outcome === 'failure') return badge(label, 'Failed', 'red');
    if (outcome === 'cancelled') return badge(label, 'Cancelled');
    if (outcome === 'skipped') return badge(label, 'Not run');
    return unknown(label);
}

export function scanBadge(label, job, policy) {
    const data = parse(job?.outputs?.scan_metrics);
    const outcome = job?.outputs?.scan_outcome || (job?.result === 'skipped' ? 'skipped' : job?.result === 'cancelled' ? 'cancelled' : '');
    if (!data || !data.targets) return outcome === 'success' ? unknown(label) : statusBadge(label, outcome);
    if (data.errors) return badge(label, 'Scan error', 'red');
    const total = Object.values(data.counts).reduce((sum, count) => sum + count, 0);
    const high = data.counts.HIGH || 0;
    const critical = data.counts.CRITICAL || 0;
    const value = policy.severity === 'HIGH,CRITICAL' || high || critical
        ? `${high} HIGH / ${critical} CRITICAL${total > high + critical ? ` + ${total - high - critical} other` : ''}`
        : `${total} finding${total === 1 ? '' : 's'}`;
    return badge(label, value, data.blocked || outcome === 'failure' || critical ? 'red' : total ? 'orange' : outcome === 'success' ? 'green' : 'gray');
}

const coverage = (label, value) => Number.isFinite(value) && value >= 0 && value <= 100
    ? badge(label, `${value.toFixed(1)}%`, value >= 80 ? 'green' : value >= 60 ? 'orange' : 'red') : unknown(label);
const rating = (label, value) => Number.isInteger(value) && value >= 1 && value <= 5
    ? badge(label, 'ABCDE'[value - 1], value === 1 ? 'green' : value <= 3 ? 'orange' : 'red') : unknown(label);

/** Aggregate only this run's job outputs. Disabled checks are omitted. */
export function collectBadges(env, release = null) {
    const jobs = JSON.parse(env.RESULTS);
    const config = parse(jobs.initialize?.outputs?.config);
    if (!config?.badges?.enabled) return null;
    const build = jobs[`${config.builder}-build`];
    const quality = jobs[`${config.builder}-quality`];
    const status = overallStatus(Object.entries(jobs).map(([name, job]) => [name, job.result]), env.CI_CANCELLED === 'true');
    const tests = parse(build?.outputs?.test_metrics);
    const unavailableTests = build?.result === 'skipped' || build?.result === 'cancelled'
        ? { outcome: build.result } : null;
    const sonar = parse(quality?.outputs?.sonar_metrics) || {};
    const security = config.security;
    const scanJobs = { dependencies: quality, docker: jobs['docker-quality'], helm: jobs['helm-quality'] };
    const scans = Object.fromEntries(Object.entries(scanJobs).map(([name, job]) => [name, {
        outcome: job?.outputs?.scan_outcome || (['skipped', 'cancelled'].includes(job?.result) ? job.result : null),
        metrics: parse(job?.outputs?.scan_metrics)
    }]));
    const badges = {
        build: badge('Build', status.toUpperCase(), status === 'success' ? 'green' : status === 'failure' ? 'red' : 'gray'),
        version: env.PROJECT_VERSION ? badge('Version', env.PROJECT_VERSION, 'blue') : unknown('Version'),
        release: release ? badge('Release', release, 'blue') : unknown('Release'),
        'unit-tests': testBadge('Unit Tests', tests?.unit || unavailableTests),
        'integration-tests': testBadge('Integration Tests', tests?.integration || unavailableTests)
    };
    if (security.sonar.enabled) {
        const gate = sonar.qualityGate || quality?.outputs?.gate_status;
        Object.assign(badges, {
            coverage: coverage('Coverage', sonar.coverage),
            'new-coverage': sonar.new_coverage == null && sonar.new_lines_to_cover === 0
                ? badge('New Coverage', 'N/A') : coverage('New Coverage', sonar.new_coverage),
            'quality-gate': ['OK', 'PASSED'].includes(gate) ? badge('Quality Gate', 'Passed', 'green') : ['ERROR', 'FAILED'].includes(gate) ? badge('Quality Gate', 'Failed', 'red') : ['WARN', 'WARNING'].includes(gate) ? badge('Quality Gate', 'Warning', 'orange') : unknown('Quality Gate'),
            'security-rating': rating('Security', sonar.security_rating),
            reliability: rating('Reliability', sonar.reliability_rating),
            maintainability: rating('Maintainability', sonar.sqale_rating),
            duplications: Number.isFinite(sonar.duplicated_lines_density) ? badge('Duplications', `${sonar.duplicated_lines_density.toFixed(1)}%`, 'blue') : unknown('Duplications'),
            'technical-debt': Number.isFinite(sonar.sqale_index) ? badge('Technical Debt', `${Math.floor(sonar.sqale_index / 60)}h ${sonar.sqale_index % 60}m`, 'blue') : unknown('Technical Debt')
        });
    }
    if (config.builder === 'npm') badges.eslint = statusBadge('ESLint', quality?.outputs?.eslint_outcome || (quality?.result === 'skipped' ? 'skipped' : ''));
    if (security.trivy.build.enabled) badges['trivy-dependencies'] = scanBadge('Trivy Dependencies', quality, security.trivy.build);
    if (config.docker.images.length && security.hadolint.enabled) badges.hadolint = statusBadge('Hadolint', jobs['docker-build']?.outputs?.lint_outcome || (jobs['docker-build']?.result === 'skipped' ? 'skipped' : ''));
    if (config.docker.images.some(image => image.publish) && security.trivy.docker.enabled) badges['trivy-docker'] = scanBadge('Trivy Docker', jobs['docker-quality'], security.trivy.docker);
    if (config.helm.charts.length && security.trivy.helm.enabled) badges['trivy-helm'] = scanBadge('Trivy Helm', jobs['helm-quality'], security.trivy.helm);
    return {
        schemaVersion: 1, repository: env.GITHUB_REPOSITORY, branch: env.GITHUB_REF_NAME,
        commit: env.GITHUB_SHA, workflow: env.GITHUB_WORKFLOW_REF, runId: env.GITHUB_RUN_ID,
        runNumber: Number(env.GITHUB_RUN_NUMBER), runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
        runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
        generatedAt: new Date().toISOString(), status, tests, sonar, scans, badges,
        publication: publicationMetrics(jobs.publish, env),
        scanPolicy: security.trivy
    };
}

export function renderFiles(metrics) {
    return Object.fromEntries([
        ...Object.entries(metrics.badges).map(([name, data]) => [`${name}.svg`, renderBadge(data)]),
        ['metrics.json', JSON.stringify(metrics, null, 2) + '\n'],
        ['README.md', `# CI metrics — ${metrics.branch}\n\n[Build #${metrics.runNumber}](${metrics.runUrl}) · ${metrics.generatedAt}\n\n${Object.keys(metrics.badges).map(name => `![${metrics.badges[name].label}](${name}.svg)`).join(' ')}\n\n[Machine-readable metrics](metrics.json)\n`]
    ]);
}

const summaryIcons = { green: '🟢', orange: '🟠', red: '🔴', gray: '⚪', blue: '🔵' };
const summaryText = value => xml(clean(value)).replace(/[|\\`*_[\]]/g, char => `&#${char.charCodeAt(0)};`);

/** Render the current run's metrics, with optional immutable links to its private SVGs. */
export function renderBadgeSummary(metrics, publication) {
    const sha = publication.commitSha;
    const published = publication.status === 'published' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(sha ?? '');
    const repository = `${new URL(metrics.runUrl).origin}/${metrics.repository}`;
    const root = published ? `${repository}/raw/${sha}/${metrics.branch}` : null;
    const lines = [
        '## 🏷️ CI Metrics & Badges', '',
        `Run #${metrics.runNumber} · Attempt ${metrics.runAttempt} · ${summaryText(metrics.branch)}`, '',
        `Badge publication: ${summaryText(publication.status)}`, ''
    ];
    if (root) {
        lines.push(`[CI Badges for this run](${repository}/tree/${sha}/${metrics.branch}) · [Metrics JSON](${repository}/blob/${sha}/${metrics.branch}/metrics.json)`, '');
    }
    lines.push(root ? '| Indicator | Result | Badge |' : '| Indicator | Result |',
        root ? '| --- | --- | --- |' : '| --- | --- |');
    for (const [name, { label, value, color }] of Object.entries(metrics.badges)) {
        const text = `${summaryIcons[color] ?? '⚪'} **${summaryText(value)}**`;
        const image = root && /^[a-z0-9-]+$/.test(name) ? `![${summaryText(label)}: ${summaryText(value)}](${root}/${name}.svg)` : '';
        lines.push(`| ${summaryText(label)} | ${text} |${root ? ` ${image} |` : ''}`);
    }
    return `\n${lines.join('\n')}\n\n`;
}

/** Summary errors must not affect CI or prevent the final Slack notification. */
function writeBadgeSummary(metrics, publication, file) {
    if (!file) return;
    try {
        appendFileSync(file, renderBadgeSummary(metrics, publication));
    } catch (error) {
        annotation('warning', `Unable to write CI badge summary: ${error.message}`);
    }
}

/** Use GitHub's Git Data API to atomically replace one branch directory, without force-pushing. */
export async function githubApi(method, endpoint, body, { execute = spawnSync, pause = delay } = {}) {
    const args = ['api', '--method', method, endpoint];
    if (body !== undefined) args.push('--input', '-');
    const request = () => execute('gh', args, { encoding: 'utf8', input: body === undefined ? undefined : JSON.stringify(body), timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
    let result = request();
    // gh stderr does not reliably expose Retry-After; do not retry rate limits or writes.
    const status = Number(result.stderr?.match(/HTTP (\d{3})/)?.[1]);
    if (method === 'GET' && result.status !== 0 &&
        ([502, 503, 504].includes(status) || result.error?.code === 'ETIMEDOUT')) {
        await pause(1000);
        result = request();
    }
    if (result.status !== 0) {
        const error = new Error(`GitHub API ${method} ${endpoint}: ${result.stderr?.trim() || result.error?.message || 'request failed'}`);
        error.status = Number(result.stderr?.match(/HTTP (\d{3})/)?.[1]);
        throw error;
    }
    return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}

export function isNewer(previous, current) {
    if (!previous) return false;
    if (previous.runId === current.runId) return previous.runAttempt >= current.runAttempt;
    // run_number is scoped to a workflow. For a changed workflow use run ID as a secondary order.
    if (previous.workflow === current.workflow) return previous.runNumber >= current.runNumber;
    return /^\d+$/.test(previous.runId) && /^\d+$/.test(current.runId) && BigInt(previous.runId) >= BigInt(current.runId);
}

export async function publishBadges(metrics, api = githubApi, pause = delay) {
    if (!['main', 'develop'].includes(metrics.branch)) throw new Error('Unsupported badge branch');
    const root = `repos/${metrics.repository}`;
    async function optional(endpoint) {
        try { return await api('GET', endpoint); } catch (error) { if (error.status === 404) return null; throw error; }
    }
    for (let attempt = 0; attempt < 4; attempt++) {
        const source = await optional(`${root}/git/ref/heads/${metrics.branch}`);
        if (source?.object?.sha !== metrics.commit) return { status: 'superseded' };
        const ref = await optional(`${root}/git/ref/heads/ci-badges`);
        const parent = ref?.object?.sha;
        let baseTree;
        if (parent) {
            const old = await optional(`${root}/contents/${metrics.branch}/metrics.json?ref=${parent}`);
            if (old?.content) {
                const previous = JSON.parse(Buffer.from(old.content, 'base64').toString('utf8'));
                if (isNewer(previous, metrics)) return { status: 'superseded' };
            }
            baseTree = (await api('GET', `${root}/git/commits/${parent}`)).tree.sha;
        }
        const files = renderFiles(metrics);
        const directory = await api('POST', `${root}/git/trees`, {
            tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content }))
        });
        const tree = await api('POST', `${root}/git/trees`, {
            ...(baseTree ? { base_tree: baseTree } : {}),
            tree: [{ path: metrics.branch, mode: '040000', type: 'tree', sha: directory.sha }]
        });
        const commit = await api('POST', `${root}/git/commits`, {
            message: `Update ${metrics.branch} CI badges (run ${metrics.runId}, attempt ${metrics.runAttempt})`,
            tree: tree.sha, parents: parent ? [parent] : []
        });
        // Avoid publishing a stale commit if a new push happened during the API calls.
        if ((await optional(`${root}/git/ref/heads/${metrics.branch}`))?.object?.sha !== metrics.commit) return { status: 'superseded' };
        try {
            if (parent) await api('PATCH', `${root}/git/refs/heads/ci-badges`, { sha: commit.sha, force: false });
            else await api('POST', `${root}/git/refs`, { ref: 'refs/heads/ci-badges', sha: commit.sha });
            return { status: 'published', commitSha: commit.sha };
        } catch (error) {
            if (![409, 422].includes(error.status) || attempt === 3) throw error;
            await pause(1000 * (attempt + 1));
        }
    }
    throw new Error('Unable to publish badges after concurrent updates');
}

/** Share the local snapshot with Slack independently of GitHub publication. */
function saveBadgeSnapshot(file, metrics, published) {
    if (!file) return;
    try {
        writeFileSync(file, JSON.stringify({ metrics, published }), { mode: 0o600 });
    } catch (error) {
        annotation('warning', `Slack badge snapshot unavailable: ${error.message}`);
    }
}

/** Report each enabled run; restrict repository writes to the two persistent badge branches. */
export async function reportBadges(env, api = githubApi) {
    const metrics = collectBadges(env);
    if (!metrics) return;
    const eligible = env.GITHUB_REF_TYPE === 'branch' && ['main', 'develop'].includes(env.GITHUB_REF_NAME);
    let publication = { status: eligible ? 'failed' : 'not applicable (branch not eligible)' };

    // The local report must survive a failed publication or repository API request.
    saveBadgeSnapshot(env.CI_BADGE_METRICS_FILE, metrics, false);
    try {
        try {
            const release = (await api('GET', `repos/${env.GITHUB_REPOSITORY}/releases/latest`))?.tag_name;
            if (release) metrics.badges.release = badge('Release', release, 'blue');
        } catch (error) {
            if (error.status !== 404) console.warn('Latest release unavailable');
        }
        saveBadgeSnapshot(env.CI_BADGE_METRICS_FILE, metrics, false);
        if (eligible) {
            // Refuse to publish internal metrics in a public repository.
            if ((await api('GET', `repos/${env.GITHUB_REPOSITORY}`))?.private !== true) {
                throw new Error('Badge publication requires a private repository');
            }
            publication = await publishBadges(metrics, api);
            if (publication.status === 'published') saveBadgeSnapshot(env.CI_BADGE_METRICS_FILE, metrics, true);
        }
        console.log(`CI badges: ${publication.status}`);
        return publication;
    } finally {
        // Report this run even when publication fails, is skipped or is superseded.
        writeBadgeSummary(metrics, publication, env.GITHUB_STEP_SUMMARY);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await reportBadges(process.env);
    } catch (error) {
        // Badge publication is informative, never a build or publication gate.
        annotation('warning', `CI badges unavailable: ${error.message}`);
    }
}
