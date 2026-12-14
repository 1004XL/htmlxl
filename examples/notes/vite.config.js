import { defineConfig } from 'vite';
import { htmlxl } from '../../vite/index.js';
import htmlxlConfig from './htmlxl.config.js';

export default defineConfig({
	plugins: [htmlxl(htmlxlConfig)],
});
