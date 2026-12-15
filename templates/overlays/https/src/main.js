import 'virtual:htmlxl/app';
import './styles/main.css';

await HtmlXL.start({
	mount() {
		const root = document.getElementById('app');
		if (!root) return;
		root.textContent = '';

		const heading = document.createElement('h1');
		heading.textContent = HtmlXL.info.appName;

		const envInfo = HtmlXL.https.getInfo();
		const status = document.createElement('p');
		status.textContent = `HtmlXL static HTTPS application ready (protocol: ${envInfo.protocol || 'unknown'}, secureContext: ${envInfo.isSecureContext}).`;

		root.append(heading, status);
	},
});
