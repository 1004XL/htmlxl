import 'virtual:htmlxl/app';
import './styles/main.css';

function makeNoteId() {
	if (typeof crypto?.randomUUID === 'function') {
		return `note-${crypto.randomUUID()}`;
	}
	return `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function mountNotes(app) {
	const root = document.getElementById('app');
	if (!root) {
		throw new Error('Missing #app container');
	}
	root.textContent = '';

	let selectedId = null;
	let notes = [];

	const header = document.createElement('header');
	header.className = 'notes-header';
	const title = document.createElement('h1');
	title.className = 'notes-title';
	title.textContent = `${app.info.appName} (HtmlXL · ${app.info.profile})`;

	const toolbar = document.createElement('div');
	toolbar.className = 'notes-toolbar';

	const newBtn = document.createElement('button');
	newBtn.type = 'button';
	newBtn.className = 'notes-btn';
	newBtn.dataset.action = 'new-note';
	newBtn.textContent = 'New Note';

	const cpBtn = document.createElement('button');
	cpBtn.type = 'button';
	cpBtn.className = 'notes-btn';
	cpBtn.dataset.action = 'checkpoint';
	cpBtn.textContent = 'Checkpoint';

	const saveBtn = document.createElement('button');
	saveBtn.type = 'button';
	saveBtn.className = 'notes-btn notes-btn-primary';
	saveBtn.dataset.action = 'save';
	saveBtn.textContent = 'Save HTML';

	toolbar.append(newBtn, cpBtn, saveBtn);
	header.append(title, toolbar);

	const statusBar = document.createElement('div');
	statusBar.className = 'notes-status';
	statusBar.dataset.part = 'status';
	statusBar.setAttribute('role', 'status');

	const alertBar = document.createElement('div');
	alertBar.className = 'notes-alert';
	alertBar.dataset.part = 'alert';
	alertBar.setAttribute('role', 'alert');
	alertBar.hidden = true;

	const layout = document.createElement('div');
	layout.className = 'notes-layout';

	const listEl = document.createElement('ul');
	listEl.className = 'notes-list';
	listEl.dataset.part = 'list';

	const editorEl = document.createElement('section');
	editorEl.className = 'notes-editor';

	const titleInput = document.createElement('input');
	titleInput.type = 'text';
	titleInput.className = 'notes-input';
	titleInput.placeholder = 'Note title';
	titleInput.dataset.part = 'title-input';

	const contentInput = document.createElement('textarea');
	contentInput.className = 'notes-textarea';
	contentInput.placeholder =
		'Write note content (staged via HtmlXL.storage.stage)...';
	contentInput.dataset.part = 'content-input';

	const deleteBtn = document.createElement('button');
	deleteBtn.type = 'button';
	deleteBtn.className = 'notes-btn';
	deleteBtn.dataset.action = 'delete-note';
	deleteBtn.textContent = 'Delete Selected Note';

	editorEl.append(titleInput, contentInput, deleteBtn);
	layout.append(listEl, editorEl);
	root.append(header, statusBar, alertBar, layout);

	let statusNote = '';

	function showError(msg) {
		alertBar.textContent = msg;
		alertBar.hidden = !msg;
	}

	function formatStatusSummary(s) {
		const rev = s.revisions.database;
		if (s.file === 'failed' || s.checkpoint === 'failed') {
			return `Save failed (rev ${rev}) — check error above`;
		}
		if (s.storageMode === 'read-only') {
			return `Read-only mode (rev ${rev})`;
		}
		if (s.storageMode === 'manual-only') {
			return `Manual-only mode (browser storage unavailable · rev ${rev}) — click Save HTML`;
		}
		if (s.file === 'saving' || s.checkpoint === 'saving') {
			return `Saving… (rev ${rev})`;
		}
		if (s.file === 'download-requested') {
			return `Download requested (rev ${rev}) — keep the downloaded .html file`;
		}
		if (s.file === 'saved') {
			return `Saved to HTML file (rev ${rev})`;
		}
		if (s.file === 'dirty') {
			if (s.database === 'pending' || s.draft === 'saved') {
				return `Draft saved in browser (rev ${rev}) — click Checkpoint or Save HTML`;
			}
			return `Checkpoint saved in browser (rev ${rev}) — click Save HTML to export file`;
		}
		return `Ready · Up to date (rev ${rev})`;
	}

	function renderStatus() {
		const s = app.storage.getStatus();
		const base = formatStatusSummary(s);
		statusBar.textContent = statusNote ? `${base} · ${statusNote}` : base;
	}

	function renderList() {
		listEl.textContent = '';
		for (const note of notes) {
			const li = document.createElement('li');
			li.className = 'notes-item';
			li.dataset.noteId = note.id;
			li.dataset.selected = String(note.id === selectedId);

			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'notes-item-btn';
			btn.textContent = note.title || '(Untitled)';
			btn.addEventListener('click', () => {
				selectedId = note.id;
				renderList();
				renderEditor();
			});

			li.append(btn);
			listEl.append(li);
		}
	}

	function renderEditor() {
		const active = notes.find((n) => n.id === selectedId) || null;
		titleInput.disabled = !active;
		contentInput.disabled = !active;
		deleteBtn.disabled = !active;
		titleInput.value = active ? active.title : '';
		contentInput.value = active ? active.content : '';
	}

	async function reloadNotes() {
		notes = await app.db.all(
			'SELECT id, title, content, created_at, updated_at FROM notes ORDER BY created_at ASC, id ASC',
		);
		if (selectedId && !notes.some((n) => n.id === selectedId)) {
			selectedId = notes[0]?.id ?? null;
		} else if (!selectedId && notes.length > 0) {
			selectedId = notes[0].id;
		}
		renderList();
		renderEditor();
	}

	newBtn.addEventListener('click', async () => {
		showError('');
		try {
			const id = makeNoteId();
			const now = new Date().toISOString();
			const nextTitle = `Note ${notes.length + 1}`;
			await app.db.run(
				'INSERT INTO notes(id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
				[id, nextTitle, '', now, now],
			);
			selectedId = id;
			await reloadNotes();
			renderStatus();
		} catch (err) {
			showError(err.message);
		}
	});

	async function stageCurrentNoteEdit() {
		if (!selectedId) return;
		showError('');
		try {
			const now = new Date().toISOString();
			const active = notes.find((n) => n.id === selectedId);
			if (active) {
				active.title = titleInput.value;
				active.content = contentInput.value;
				active.updated_at = now;
			}
			renderList();
			await app.storage.stage({
				key: `note:${selectedId}:edit`,
				replaceable: true,
				sql: 'UPDATE notes SET title = ?, content = ?, updated_at = ? WHERE id = ?',
				params: [titleInput.value, contentInput.value, now, selectedId],
			});
			renderStatus();
		} catch (err) {
			showError(err.message);
		}
	}

	titleInput.addEventListener('input', () => {
		statusNote = '';
		stageCurrentNoteEdit();
	});
	contentInput.addEventListener('input', () => {
		statusNote = '';
		stageCurrentNoteEdit();
	});

	deleteBtn.addEventListener('click', async () => {
		if (!selectedId) return;
		showError('');
		try {
			await app.db.run('DELETE FROM notes WHERE id = ?', [selectedId]);
			selectedId = null;
			await reloadNotes();
			renderStatus();
		} catch (err) {
			showError(err.message);
		}
	});

	cpBtn.addEventListener('click', async () => {
		showError('');
		statusNote = '';
		try {
			await app.storage.checkpoint();
			await reloadNotes();
			renderStatus();
		} catch (err) {
			showError(err.message);
		}
	});

	saveBtn.addEventListener('click', () => {
		showError('');
		statusNote = '';
		app.storage
			.save()
			.then(async (res) => {
				if (res?.status === 'cancelled') {
					statusNote = 'Save cancelled (browser data preserved)';
				} else if (res?.status === 'saved') {
					statusNote = `Written to ${res.filename || 'HTML file'}`;
				}
				await reloadNotes();
				renderStatus();
			})
			.catch((err) => {
				showError(err.message);
			});
	});

	const onStatusChange = () => renderStatus();
	const onError = (ev) =>
		showError(ev.detail?.error?.message || 'System error');
	app.events.addEventListener('storage:statuschange', onStatusChange);
	app.events.addEventListener('app:error', onError);

	await reloadNotes();
	renderStatus();

	return () => {
		app.events.removeEventListener('storage:statuschange', onStatusChange);
		app.events.removeEventListener('app:error', onError);
		root.textContent = '';
	};
}

await HtmlXL.start({
	mount: mountNotes,
});
