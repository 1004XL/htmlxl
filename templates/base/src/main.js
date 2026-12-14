import 'virtual:htmlxl/app';
import './styles/main.css';

await HtmlXL.start({
	mount() {
		const root = document.getElementById('app');
		if (!root) return;
		root.textContent = '';

		const heading = document.createElement('h1');
		heading.textContent = HtmlXL.info.appName;

		const meta = document.createElement('p');
		meta.textContent = `HtmlXL ${HtmlXL.info.profile} application ready.`;

		root.append(heading, meta);
	},
});
