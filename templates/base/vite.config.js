import { defineConfig } from 'vite';
import { htmlxl } from 'htmlxl/vite';
import config from './htmlxl.config.js';

export default defineConfig({
	plugins: [htmlxl(config)],
});
