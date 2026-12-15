import { describe, expect, it } from 'vitest';
import { buildSlackMessage } from '../../ci/src/slack.js';

const message = {
    repository: 'bruxless/backend-java-patientmanager',
    branch: 'develop',
    version: '1.2.2-SNAPSHOT',
    runNumber: '1034',
    url: 'https://github.com/bruxless/backend-java-patientmanager/actions/runs/123',
    results: [['maven-build', 'success'], ['docker-build', 'failure'], ['helm-build', 'skipped']]
};

describe('Slack notifications', () => {
    it('keeps successful builds compact', () => {
        const payload = buildSlackMessage({ ...message, status: 'success', results: [] });
        expect(payload.attachments[0].color).toBe('#2EB67D');
        expect(payload.attachments[0].blocks).toHaveLength(2);
    });

    it('shows only unsuccessful jobs', () => {
        const payload = buildSlackMessage({ ...message, status: 'failure' });
        const details = payload.attachments[0].blocks[2].elements[0].text;
        expect(details).toContain(':x: docker-build');
        expect(details).not.toContain('maven-build');
        expect(details).not.toContain('helm-build');
    });

    it('supports cancelled releases and missing versions', () => {
        const payload = buildSlackMessage({ ...message, status: 'cancelled', release: true, version: '' });
        expect(payload.text).toContain('Release Cancelled');
        expect(payload.attachments[0].color).toBe('#ECB22E');
        expect(payload.attachments[0].blocks[1].elements[0].text).not.toContain(':package:');
    });
});
