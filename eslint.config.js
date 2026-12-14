import js from '@eslint/js';
import globals from 'globals';

export default [
	{
		ignores: [
			'node_modules/**',
			'dist/**',
			'directions/**',
			'direction/**',
			'examples/*/dist/**',
			'templates/**',
		],
	},
	{
		files: ['**/*.js', '**/*.mjs'],
		...js.configs.recommended,
		languageOptions: {
			ecmaVersion: 'latest',
			sourceType: 'module',
			globals: {
				...globals.node,
			},
		},
		rules: {
			eqeqeq: ['error', 'always'],
			'no-var': 'error',
			'prefer-const': 'error',
		},
	},
	{
		files: ['runtime/**/*.js'],
		ignores: ['runtime/**/*.worker.js'],
		languageOptions: {
			globals: {
				...globals.browser,
			},
		},
	},
	{
		files: ['runtime/**/*.worker.js'],
		languageOptions: {
			globals: {
				...globals.worker,
			},
		},
	},
	{
		files: ['examples/*/src/**/*.js'],
		languageOptions: {
			globals: {
				...globals.browser,
				HtmlXL: 'readonly',
			},
		},
	},
];
