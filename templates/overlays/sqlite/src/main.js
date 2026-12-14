import 'virtual:htmlxl/app';
import './styles/main.css';

await HtmlXL.start({
	mount() {
		const root = document.getElementById('app');
		if (!root) return;
		root.textContent = '';

		const heading = document.createElement('h1');
		heading.textContent = HtmlXL.info.appName;

		const status = HtmlXL.storage.getStatus();
		const meta = document.createElement('p');
		meta.textContent = `HtmlXL stateful application ready (mode: ${status.storageMode}, file: ${status.file}).`;

		root.append(heading, meta);
	},
});
