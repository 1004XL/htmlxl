export default {
	app: {
		id: '{{APP_ID}}',
		name: '{{APP_NAME}}',
		version: '0.1.0',
	},
	profile: 'stateful',
	modules: ['sqlite'],
	output: {
		filename: '{{OUTPUT_FILENAME}}',
	},
	database: {
		schema: './src/database/schema.sql',
		migrations: './src/database/migrations',
	},
	persistence: {
		autosave: true,
		checkpointIntervalMs: 60000,
	},
	network: {
		enabled: false,
	},
};
