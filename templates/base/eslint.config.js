import js from '@eslint/js';
import globals from 'globals';

export default [
	{
		ignores: ['node_modules/**', 'dist/**', 'directions/**'],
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
		files: ['src/**/*.js'],
		languageOptions: {
			globals: {
				...globals.browser,
				HtmlXL: 'readonly',
			},
		},
	},
];
