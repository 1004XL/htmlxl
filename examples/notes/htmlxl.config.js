export default {
	app: {
		id: 'htmlxl-notes',
		name: 'Notes',
		version: '0.1.0',
	},
	profile: 'stateful',
	output: {
		filename: 'Notes.html',
	},
	database: {
		schema: './src/database/schema.sql',
	},
	persistence: {
		autosave: true,
		checkpointIntervalMs: 60000,
	},
	network: {
		enabled: false,
	},
};
