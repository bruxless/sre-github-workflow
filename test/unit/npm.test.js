import { describe, it, expect } from 'vitest';
import { buildVersion } from '../../ci/src/npm.js';

describe('npm build version', () => {
    it('adds the build number only on development branches', () => {
        expect(buildVersion('1.2.3-SNAPSHOT', true, '42-7')).toBe('1.2.3-SNAPSHOT-42-7');
        expect(buildVersion('1.2.3', false, '42-7')).toBe('1.2.3');
    });
    it('rejects unsafe versions', () => {
        expect(() => buildVersion('1.2.3\ninvalid', false, '42-7')).toThrow();
    });
});
