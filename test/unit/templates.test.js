import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { describe, it, expect } from 'vitest';
import { renderTemplates } from '../../ci/src/templates.js';

describe('Distribution templates', () => {
    it('preserves binary files and replaces all tokens literally', () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-npm-'));
        try {
            mkdirSync(join(root, 'docker'));
            writeFileSync(join(root, 'docker', 'service.Dockerfile'), '@project.name@ @project.version@ @project.description@ @project.artifactId@ @project.name@');
            const binary = Buffer.from([0, 255, 1]);
            writeFileSync(join(root, 'docker', 'binary'), binary);
            renderTemplates(root, 'docker', 'target/docker', { name: 'web', version: '1.2.3', description: '$& / \\ test' });
            expect(readFileSync(join(root, 'target/docker/service.Dockerfile'), 'utf8')).toBe('web 1.2.3 $& / \\ test web web');
            expect(readFileSync(join(root, 'target/docker/binary'))).toEqual(binary);
            expect(() => renderTemplates(root, 'docker', '../outside', {})).toThrow();
            symlinkSync(join(root, 'docker'), join(root, 'linked'));
            expect(() => renderTemplates(root, 'linked', 'target/linked', {})).toThrow();
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('renders Docker and Helm templates using identical project metadata', () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-templates-'));
        try {
            const project = {
                artifactId: 'sample-app',
                name: 'Sample application',
                version: '1.2.3-SNAPSHOT-42-7',
                description: 'Example application'
            };
            const files = {
                'docker/service.Dockerfile': 'FROM scratch\nLABEL version="@project.version@"\nCOPY dist/ /app/\n',
                'docker/metrics.Dockerfile': 'FROM scratch\nLABEL version="@project.version@"\n',
                'helm/Chart.yaml': 'apiVersion: v2\nname: @project.artifactId@\nversion: @project.version@\nappVersion: "@project.version@"\ndescription: "@project.description@"\n',
                'helm/values.yaml': 'image:\n  repository: @project.artifactId@-service\n  tag: "@project.version@"\nmetrics:\n  repository: @project.artifactId@-metrics\n  tag: "@project.version@"\n',
                'helm/templates/deployment.yaml': 'image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"\n',
                'helm/.helmignore': '*.tmp\n'
            };
            for (const [file, content] of Object.entries(files)) {
                const path = join(root, file);
                mkdirSync(dirname(path), { recursive: true });
                writeFileSync(path, content);
            }
            renderTemplates(root, 'docker', 'target/docker', project);
            renderTemplates(root, 'helm', 'target/helm/sample-app', project);

            const readDocker = (file) => readFileSync(join(root, 'target/docker', file), 'utf8');
            const readHelm = (file) => readFileSync(join(root, 'target/helm/sample-app', file), 'utf8');
            for (const file of ['service.Dockerfile', 'metrics.Dockerfile']) {
                expect(readDocker(file)).toContain(`version="${project.version}"`);
                expect(readDocker(file)).not.toMatch(/@project\./);
            }
            expect(readDocker('service.Dockerfile')).toContain('COPY dist/ /app/');
            expect(readHelm('Chart.yaml')).toBe(`apiVersion: v2\nname: sample-app\nversion: ${project.version}\nappVersion: "${project.version}"\ndescription: "Example application"\n`);
            expect(readHelm('values.yaml')).toBe(`image:\n  repository: sample-app-service\n  tag: "${project.version}"\nmetrics:\n  repository: sample-app-metrics\n  tag: "${project.version}"\n`);
            expect(readHelm('templates/deployment.yaml')).toBe(files['helm/templates/deployment.yaml']);
            expect(readHelm('.helmignore')).toBe(files['helm/.helmignore']);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
