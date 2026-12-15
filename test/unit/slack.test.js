import { describe, expect, it } from 'vitest';
import { buildSlackMessage, jobLabel } from '../../ci/src/slack.js';

const message = {
    repository: 'bruxless/backend-java-patientmanager',
    branch: 'develop',
    version: '1.2.2-SNAPSHOT',
    runNumber: '1034',
    url: 'https://github.com/bruxless/backend-java-patientmanager/actions/runs/123',
    results: [['maven-build', 'success'], ['docker-build', 'failure'], ['docker-quality', 'failure'], ['helm-build', 'skipped'], ['helm-quality', 'failure']]
};

describe('Slack notifications', () => {
    it('uses readable labels and preserves unknown job IDs', () => {
        expect(jobLabel('maven-build')).toBe('🔨 Maven · Build & Test');
        expect(jobLabel('custom-job')).toBe('custom-job');
    });

    it('keeps successful builds compact', () => {
        const payload = buildSlackMessage({ ...message, status: 'success', results: [] });
        expect(payload.attachments[0].color).toBe('#2EB67D');
        expect(payload.attachments[0].blocks).toHaveLength(2);
    });

    it('shows only unsuccessful jobs', () => {
        const payload = buildSlackMessage({ ...message, status: 'failure' });
        const details = payload.attachments[0].blocks[2].elements[0].text;
        expect(details).toContain(':x: 🔨 Docker · Build');
        expect(details).toContain(':x: 🛡️ Docker · Quality &amp; Security');
        expect(details).not.toContain('Maven · Build');
        expect(details).not.toContain('Helm · Build');
        expect(details).toContain(':x: 🛡️ Helm · Quality &amp; Security');
    });

    it('supports cancelled releases and missing versions', () => {
        const payload = buildSlackMessage({ ...message, status: 'cancelled', release: true, version: '' });
        expect(payload.text).toContain('Release Cancelled');
        expect(payload.attachments[0].color).toBe('#ECB22E');
        expect(payload.attachments[0].blocks[1].elements[0].text).not.toContain(':package:');
    });
});
