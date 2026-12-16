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
		rules: {
			'no-eval': 'error',
			'no-implied-eval': 'error',
			'no-new-func': 'error',
			'no-script-url': 'error',
			'no-restricted-syntax': [
				'error',
				{
					selector:
						"AssignmentExpression[left.type='MemberExpression'][left.property.name=/^(innerHTML|outerHTML)$/]",
					message:
						'Avoid assigning to innerHTML/outerHTML (XSS risk). Use textContent or native DOM nodes.',
				},
				{
					selector:
						"CallExpression[callee.property.name='insertAdjacentHTML']",
					message:
						'Avoid insertAdjacentHTML (XSS risk). Use textContent or native DOM nodes.',
				},
				{
					selector:
						"CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]",
					message:
						'Avoid document.write/writeln (XSS risk). Use native DOM APIs.',
				},
				{
					selector:
						"CallExpression[callee.property.name=/^(all|get|scalar|run)$/] > TemplateLiteral.arguments:first-child[expressions.length>0]",
					message:
						'Do not interpolate expressions into SQL strings. Use parameterized bindings (? or :name) in params instead.',
				},
				{
					selector:
						"CallExpression[callee.property.name='stage'] ObjectExpression > Property[key.name='sql'] > TemplateLiteral[expressions.length>0]",
					message:
						'Do not interpolate expressions into staged SQL strings. Use params instead.',
				},
				{
					selector:
						"CallExpression[callee.property.name='transaction'] ArrayExpression ObjectExpression > Property[key.name='sql'] > TemplateLiteral[expressions.length>0]",
					message:
						'Do not interpolate expressions into transaction SQL strings. Use params instead.',
				},
			],
		},
	},
];
