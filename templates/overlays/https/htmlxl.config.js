export default {
	app: {
		id: '{{APP_ID}}',
		name: '{{APP_NAME}}',
		version: '0.1.0',
	},
	profile: 'stateless',
	modules: ['https'],
	output: {
		filename: 'index.html',
	},
	https: {
		referrer: 'strict-origin-when-cross-origin',
		meta: {
			description: '{{APP_NAME}}',
		},
	},
	network: {
		enabled: false,
	},
};
