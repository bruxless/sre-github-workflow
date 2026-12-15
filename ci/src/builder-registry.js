// Supported builders and their distribution strategy.
export const builderRegistry = Object.freeze({
    maven: Object.freeze({ label: 'Maven', preparation: 'maven' }),
    npm: Object.freeze({ label: 'NPM', preparation: 'templates' })
});
