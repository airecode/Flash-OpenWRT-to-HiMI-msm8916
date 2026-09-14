// Run the LuCI views outside a browser with minimal stubs, to catch runtime
// errors in load()/render() that a syntax check cannot see.
const fs = require('fs');
const path = require('path');

// --- stubs -----------------------------------------------------------------

function El(tag, attrs, children) {
	this.tag = tag;
	this.attrs = attrs || {};
	this.children = [];
	this.classList = {
		add() {}, remove() {}, toggle() {}
	};
	this.textContent = '';
	const push = (c) => {
		if (c == null || c === false) return;
		if (Array.isArray(c)) return c.forEach(push);
		this.children.push(c);
	};
	if (children !== undefined) push(children);
}

// LuCI's E(): E(tag, attrs, children) or E(array) or E(tag, children)
function E(a, b, c) {
	if (Array.isArray(a)) return new El('#fragment', {}, a);
	if (b !== undefined && (typeof b !== 'object' || Array.isArray(b) || b instanceof El))
		return new El(a, {}, b);
	return new El(a, b, c);
}

String.prototype.format = function () {
	const args = arguments;
	let i = 0;
	return this.replace(/%[sdif%]/g, (m) => (m === '%%' ? '%' : String(args[i++])));
};

const _ = (s) => s;

const L = {
	resolveDefault: (p, d) => Promise.resolve(p).then((v) => (v == null ? d : v), () => d)
};

const ui = {
	addNotification: () => {},
	showModal: () => {},
	hideModal: () => {},
	createHandlerFn(ctx, name) {
		if (typeof ctx[name] !== 'function' && typeof name !== 'function')
			throw new Error('createHandlerFn: no such handler: ' + name);
		return function () {};
	}
};

const rpc = { declare: (o) => () => Promise.resolve({}) };
const dom = {};
const view = { extend: (o) => o };

// document.head.append(E('style'...)) is called at module scope
global.document = {
	head: { append() {} },
	getElementById: () => ({ value: '', textContent: '', focus() {}, classList: { add(){}, remove(){}, toggle(){} } }),
	querySelectorAll: () => ({ forEach() {} }),
	querySelector: () => null
};
global.E = E;
global.L = L;
global._ = _;

// --- driver ----------------------------------------------------------------

function loadView(file) {
	const src = fs.readFileSync(file, 'utf8');
	const fn = new Function('view', 'rpc', 'ui', 'dom', 'E', '_', 'L', src);
	return fn(view, rpc, ui, dom, E, _, L);
}

function walk(node, depth, out) {
	if (!(node instanceof El)) {
		if (node != null && node !== false) out.push('  '.repeat(depth) + 'text: ' + String(node).slice(0, 60));
		return;
	}
	out.push('  '.repeat(depth) + '<' + node.tag + (node.attrs.class ? ' class="' + node.attrs.class + '"' : '') + '>');
	node.children.forEach((c) => walk(c, depth + 1, out));
}

const cases = [
	{
		file: 'inbox.js',
		name: 'inbox / no SIM (live payload)',
		data: [
			{ ok: true, modem: 0, state: 'failed', failed_reason: 'sim-missing', sim: '--',
			  signal: '0', operator: '--', registration: '--', imei: '350000000000000',
			  messaging_ready: false },
			{ ok: false, error: 'modem not enabled yet' }
		]
	},
	{
		file: 'inbox.js',
		name: 'inbox / registered with two messages',
		data: [
			{ ok: true, modem: 0, state: 'registered', failed_reason: '--', sim: '/org/.../SIM/0',
			  signal: '71', operator: 'Test Net', registration: 'home', imei: '350000000000000',
			  messaging_ready: true },
			{ ok: true, count: 2, messages: [
				{ path: '/org/freedesktop/ModemManager1/SMS/1', index: '1', number: '+10000000',
				  text: 'hello\nworld', timestamp: '2026-09-14T06:00:00+00:00', state: 'received', pdu_type: 'deliver' },
				{ path: '/org/freedesktop/ModemManager1/SMS/2', index: '2', number: '+10000001',
				  text: 'second', timestamp: '--', state: 'stored', pdu_type: 'deliver' }
			] }
		]
	},
	{
		file: 'inbox.js',
		name: 'inbox / backend hard failure',
		data: [ { ok: false, error: 'ModemManager reports no modem' }, { ok: false, error: 'ModemManager reports no modem' } ]
	},
	{
		file: 'inbox.js',
		name: 'inbox / empty inbox',
		data: [ { ok: true, state: 'registered', messaging_ready: true, operator: 'X' }, { ok: true, count: 0, messages: [] } ]
	},
	{
		file: 'send.js',
		name: 'send / no SIM',
		data: { ok: true, state: 'failed', failed_reason: 'sim-missing', messaging_ready: false }
	},
	{
		file: 'send.js',
		name: 'send / ready',
		data: { ok: true, state: 'registered', messaging_ready: true, operator: 'Test Net' }
	},
	{
		file: 'send.js',
		name: 'send / backend failure',
		data: { ok: false, error: 'ModemManager reports no modem' }
	}
];

let failed = 0;
const dir = path.join(__dirname, '..', 'files', 'www', 'luci-static', 'resources', 'view', 'smsmm');

for (const c of cases) {
	const v = loadView(path.join(dir, c.file));
	process.stdout.write(c.name.padEnd(40));
	try {
		if (typeof v.render !== 'function') throw new Error('no render()');
		const tree = v.render.call(v, c.data);
		if (!(tree instanceof El)) throw new Error('render() did not return an element');
		const out = [];
		walk(tree, 0, out);
		if (out.length < 3) throw new Error('render() produced a suspiciously empty tree');
		console.log('OK  (' + out.length + ' nodes)');
	} catch (e) {
		failed++;
		console.log('FAIL: ' + e.message);
		if (process.env.VERBOSE) console.log(e.stack);
	}
}

// Also exercise the estimate() helper in send.js indirectly via a fresh load,
// and the selectedRefs/handler wiring on inbox.
try {
	const inbox = loadView(path.join(dir, 'inbox.js'));
	['handleDelete', 'handleRefresh', 'selectedRefs', 'renderStatus', 'renderTable'].forEach((m) => {
		if (typeof inbox[m] !== 'function') throw new Error('inbox missing ' + m);
	});
	const send = loadView(path.join(dir, 'send.js'));
	['handleSend', 'renderWarning'].forEach((m) => {
		if (typeof send[m] !== 'function') throw new Error('send missing ' + m);
	});
	console.log('handler wiring'.padEnd(40) + 'OK');
} catch (e) {
	failed++;
	console.log('handler wiring'.padEnd(40) + 'FAIL: ' + e.message);
}

console.log(failed ? '\n' + failed + ' case(s) failed' : '\nall cases passed');
process.exit(failed ? 1 : 0);
