import 'virtual:htmlxl/app';
import './styles/main.css';
import iconUrl from './assets/icon.svg';

const MAX_DIGITS = 16;

function formatNumber(num) {
	if (!Number.isFinite(num)) {
		return null;
	}
	// Avoid binary floating-point dust such as 0.1 + 0.2 = 0.30000000000000004
	const normalized = Number(num.toPrecision(12));
	return Object.is(normalized, -0) ? '0' : String(normalized);
}

function compute(left, operator, right) {
	if (!Number.isFinite(left) || !Number.isFinite(right)) {
		return { ok: false, error: 'Invalid numeric operand' };
	}
	let value;
	switch (operator) {
		case '+':
			value = left + right;
			break;
		case '-':
			value = left - right;
			break;
		case '*':
			value = left * right;
			break;
		case '/':
			if (right === 0) {
				return { ok: false, error: 'Cannot divide by zero' };
			}
			value = left / right;
			break;
		default:
			return { ok: false, error: 'Unsupported operator' };
	}
	const formatted = formatNumber(value);
	if (formatted === null) {
		return { ok: false, error: 'Result is out of finite numeric range' };
	}
	return { ok: true, value: Number(formatted), text: formatted };
}

function createCalculatorState() {
	return {
		display: '0',
		storedValue: null,
		operator: null,
		waitingForOperand: false,
		expression: '',
		error: '',
	};
}

function mountCalculator(app) {
	const root = document.getElementById('app');
	if (!root) {
		throw new Error('Missing #app mount container');
	}
	root.textContent = '';

	const state = createCalculatorState();

	const header = document.createElement('header');
	header.className = 'calc-header';
	const icon = document.createElement('img');
	icon.className = 'calc-icon';
	icon.src = iconUrl;
	icon.alt = 'Calculator icon';

	const titleWrap = document.createElement('div');
	const title = document.createElement('h1');
	title.className = 'calc-title';
	title.textContent = `${app.info.appName} (HtmlXL)`;
	const meta = document.createElement('p');
	meta.className = 'calc-meta';
	meta.textContent = `profile: ${app.info.profile} · offline · v${app.info.appVersion}`;
	titleWrap.append(title, meta);
	header.append(icon, titleWrap);

	const screen = document.createElement('section');
	screen.className = 'calc-screen';
	screen.setAttribute('aria-label', 'Calculator display');

	const expressionEl = document.createElement('div');
	expressionEl.className = 'calc-expression';
	expressionEl.dataset.part = 'expression';

	const displayEl = document.createElement('output');
	displayEl.className = 'calc-display';
	displayEl.dataset.part = 'display';

	const errorEl = document.createElement('div');
	errorEl.className = 'calc-error';
	errorEl.dataset.part = 'error';
	errorEl.setAttribute('role', 'alert');

	screen.append(expressionEl, displayEl, errorEl);

	const grid = document.createElement('div');
	grid.className = 'calc-grid';

	const keys = [
		{ label: 'C', action: 'clear', className: 'calc-btn-op' },
		{ label: 'CE', action: 'clear-entry', className: 'calc-btn-op' },
		{ label: '⌫', action: 'backspace', className: 'calc-btn-op' },
		{
			label: '÷',
			action: 'operator',
			value: '/',
			className: 'calc-btn-op',
		},
		{ label: '7', action: 'digit', value: '7' },
		{ label: '8', action: 'digit', value: '8' },
		{ label: '9', action: 'digit', value: '9' },
		{
			label: '×',
			action: 'operator',
			value: '*',
			className: 'calc-btn-op',
		},
		{ label: '4', action: 'digit', value: '4' },
		{ label: '5', action: 'digit', value: '5' },
		{ label: '6', action: 'digit', value: '6' },
		{
			label: '−',
			action: 'operator',
			value: '-',
			className: 'calc-btn-op',
		},
		{ label: '1', action: 'digit', value: '1' },
		{ label: '2', action: 'digit', value: '2' },
		{ label: '3', action: 'digit', value: '3' },
		{
			label: '+',
			action: 'operator',
			value: '+',
			className: 'calc-btn-op',
		},
		{ label: '±', action: 'toggle-sign' },
		{ label: '0', action: 'digit', value: '0' },
		{ label: '.', action: 'decimal' },
		{ label: '=', action: 'equals', className: 'calc-btn-eq' },
	];

	function render() {
		expressionEl.textContent = state.expression;
		displayEl.textContent = state.display;
		errorEl.textContent = state.error;
	}

	function clearAll() {
		Object.assign(state, createCalculatorState());
	}

	function inputDigit(digit) {
		if (state.error) {
			clearAll();
		}
		if (state.waitingForOperand) {
			state.display = digit;
			state.waitingForOperand = false;
			return;
		}
		if (
			state.display.replace('-', '').replace('.', '').length >= MAX_DIGITS
		) {
			return;
		}
		state.display =
			state.display === '0' ? digit : `${state.display}${digit}`;
	}

	function inputDecimal() {
		if (state.error) {
			clearAll();
		}
		if (state.waitingForOperand) {
			state.display = '0.';
			state.waitingForOperand = false;
			return;
		}
		if (!state.display.includes('.')) {
			state.display = `${state.display}.`;
		}
	}

	function backspace() {
		if (state.error) {
			clearAll();
			return;
		}
		if (state.waitingForOperand) return;
		const next = state.display.slice(0, -1);
		state.display = next === '' || next === '-' ? '0' : next;
	}

	function toggleSign() {
		if (state.error) {
			clearAll();
			return;
		}
		if (state.display === '0') return;
		state.display = state.display.startsWith('-')
			? state.display.slice(1)
			: `-${state.display}`;
	}

	function inputOperator(nextOp) {
		if (state.error) {
			clearAll();
		}
		const currentVal = Number(state.display);
		if (state.storedValue === null) {
			state.storedValue = currentVal;
		} else if (!state.waitingForOperand && state.operator) {
			const res = compute(state.storedValue, state.operator, currentVal);
			if (!res.ok) {
				state.error = res.error;
				state.storedValue = null;
				state.operator = null;
				state.waitingForOperand = true;
				return;
			}
			state.storedValue = res.value;
			state.display = res.text;
		}
		state.operator = nextOp;
		state.waitingForOperand = true;
		state.expression = `${state.storedValue} ${nextOp}`;
	}

	function evaluateEquals() {
		if (state.error) {
			return;
		}
		if (state.operator === null || state.storedValue === null) {
			return;
		}
		const rightVal = Number(state.display);
		const res = compute(state.storedValue, state.operator, rightVal);
		if (!res.ok) {
			state.error = res.error;
			state.expression = `${state.storedValue} ${state.operator} ${rightVal} =`;
			state.storedValue = null;
			state.operator = null;
			state.waitingForOperand = true;
			return;
		}
		state.expression = `${state.storedValue} ${state.operator} ${rightVal} =`;
		state.display = res.text;
		state.storedValue = null;
		state.operator = null;
		state.waitingForOperand = true;
	}

	function dispatchKey(action, value) {
		switch (action) {
			case 'clear':
				clearAll();
				break;
			case 'clear-entry':
				state.display = '0';
				state.error = '';
				break;
			case 'backspace':
				backspace();
				break;
			case 'digit':
				inputDigit(value);
				break;
			case 'decimal':
				inputDecimal();
				break;
			case 'toggle-sign':
				toggleSign();
				break;
			case 'operator':
				inputOperator(value);
				break;
			case 'equals':
				evaluateEquals();
				break;
			default:
				break;
		}
		render();
	}

	for (const key of keys) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = key.className
			? `calc-btn ${key.className}`
			: 'calc-btn';
		btn.textContent = key.label;
		btn.dataset.action = key.action;
		if (key.value !== undefined) {
			btn.dataset.value = key.value;
		}
		btn.addEventListener('click', () => dispatchKey(key.action, key.value));
		grid.append(btn);
	}

	const onKeyDown = (event) => {
		if (event.key >= '0' && event.key <= '9') {
			dispatchKey('digit', event.key);
		} else if (event.key === '.') {
			dispatchKey('decimal');
		} else if (['+', '-', '*', '/'].includes(event.key)) {
			event.preventDefault();
			dispatchKey('operator', event.key);
		} else if (event.key === 'Enter' || event.key === '=') {
			event.preventDefault();
			dispatchKey('equals');
		} else if (event.key === 'Backspace') {
			dispatchKey('backspace');
		} else if (event.key === 'Escape') {
			dispatchKey('clear');
		}
	};
	window.addEventListener('keydown', onKeyDown);

	root.append(header, screen, grid);
	render();

	return () => {
		window.removeEventListener('keydown', onKeyDown);
		root.textContent = '';
	};
}

await HtmlXL.start({
	mount: mountCalculator,
});
