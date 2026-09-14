'use strict';
'require view';
'require rpc';
'require ui';
'require dom';

/*
	luci-app-smsmm - read SMS via ModemManager

	Structure follows luci-app-sms-tool-js (Rafal Wabik / IceG, GPL-3.0), but
	all modem access goes through ModemManager's D-Bus API via mmcli instead of
	sms_tool: on this device the AT ports are WWAN-subsystem character devices
	and sms_tool's recv/status fail on reopen with EBADF.
*/

var callStatus = rpc.declare({
	object: 'luci.smsmm',
	method: 'status'
});

var callListSMS = rpc.declare({
	object: 'luci.smsmm',
	method: 'list_sms'
});

var callDeleteSMS = rpc.declare({
	object: 'luci.smsmm',
	method: 'delete_sms',
	params: [ 'ref' ]
});

document.head.append(E('style', { 'type': 'text/css' }, `
#smsmm-table { width: 100%; border-collapse: collapse; }
#smsmm-table th, #smsmm-table td {
	padding: 8px 10px;
	vertical-align: top;
	text-align: left;
	border-bottom: 1px solid var(--border-color-medium, #ccc);
}
#smsmm-table th { white-space: nowrap; }
#smsmm-table tr:nth-child(even) td { background: var(--background-color-medium, rgba(0,0,0,.03)); }
#smsmm-table td.smsmm-text { white-space: pre-wrap; word-break: break-word; }
#smsmm-table td.smsmm-nr, #smsmm-table td.smsmm-when { white-space: nowrap; }
.smsmm-chk { width: 2em; }
.smsmm-meta { display: flex; flex-wrap: wrap; gap: 6px 24px; margin-bottom: .5em; }
.smsmm-meta div { min-width: 11em; }
.smsmm-meta span.k { color: var(--text-color-low, #666); margin-right: .4em; }
`));

function fmtState(st) {
	// ModemManager SMS states: unknown, stored, receiving, received, sending, sent
	switch (st) {
	case 'received': return _('Received');
	case 'stored':   return _('Stored');
	case 'sent':     return _('Sent');
	case 'sending':  return _('Sending');
	case 'receiving':return _('Receiving');
	default:         return st || '--';
	}
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callListSMS(), {})
		]);
	},

	// Collect the refs of every ticked row.
	selectedRefs: function() {
		var refs = [];
		document.querySelectorAll('#smsmm-table input[type="checkbox"][data-ref]').forEach(function(cb) {
			if (cb.checked)
				refs.push(cb.getAttribute('data-ref'));
		});
		return refs;
	},

	handleDelete: function(ev) {
		var refs = this.selectedRefs();

		if (!refs.length)
			return ui.addNotification(null, E('p', _('No messages selected.')), 'warning');

		if (!confirm(_('Delete %d selected message(s)? This cannot be undone.').format(refs.length)))
			return;

		ui.showModal(_('Deleting'), [ E('p', { 'class': 'spinning' }, _('Removing messages from the modem…')) ]);

		// Delete sequentially: the modem serialises these anyway.
		var errors = [];
		var chain = refs.reduce(function(p, ref) {
			return p.then(function() {
				return callDeleteSMS(ref).then(function(res) {
					if (res && res.ok === false)
						errors.push(ref + ': ' + (res.error || _('unknown error')));
				}, function(err) {
					errors.push(ref + ': ' + err);
				});
			});
		}, Promise.resolve());

		return chain.then(function() {
			ui.hideModal();
			if (errors.length)
				ui.addNotification(null, E('p', _('Some messages could not be deleted:') + ' ' + errors.join('; ')), 'error');
			return location.reload();
		});
	},

	handleRefresh: function() {
		return location.reload();
	},

	renderStatus: function(st) {
		if (!st || st.ok === false) {
			return E('div', { 'class': 'alert-message warning' }, [
				E('p', {}, [
					E('strong', {}, _('Modem unavailable') + ': '),
					(st && st.error) ? st.error : _('ModemManager did not return a modem.')
				])
			]);
		}

		var rows = E('div', { 'class': 'smsmm-meta' }, [
			E('div', {}, [ E('span', { 'class': 'k' }, _('State')), E('strong', {}, st.state || '--') ]),
			E('div', {}, [ E('span', { 'class': 'k' }, _('SIM')), st.sim || '--' ]),
			E('div', {}, [ E('span', { 'class': 'k' }, _('Operator')), st.operator || '--' ]),
			E('div', {}, [ E('span', { 'class': 'k' }, _('Registration')), st.registration || '--' ]),
			E('div', {}, [ E('span', { 'class': 'k' }, _('Signal')), (st.signal || '--') + ' %' ]),
			E('div', {}, [ E('span', { 'class': 'k' }, _('IMEI')), st.imei || '--' ])
		]);

		if (st.messaging_ready)
			return E('div', {}, [ rows ]);

		// Not ready: explain exactly why, since sim-missing is the common case.
		var why = (st.failed_reason && st.failed_reason != '--')
			? st.failed_reason
			: (st.state || _('not enabled'));

		var hint = (st.failed_reason == 'sim-missing')
			? _('No SIM card is detected. Insert a SIM and the modem will register automatically.')
			: _('The modem must be enabled and registered before messaging works.');

		return E('div', {}, [
			rows,
			E('div', { 'class': 'alert-message warning' }, [
				E('p', {}, [
					E('strong', {}, _('Messaging unavailable') + ': '),
					why, ' — ', hint
				])
			])
		]);
	},

	renderTable: function(list) {
		if (!list || list.ok === false) {
			return E('div', { 'class': 'alert-message warning' },
				E('p', {}, (list && list.error) ? list.error : _('Could not read messages.')));
		}

		var msgs = list.messages || [];

		if (!msgs.length)
			return E('p', { 'class': 'cbi-value-description' }, _('No messages stored on the modem.'));

		var rows = msgs.map(function(m) {
			return E('tr', {}, [
				E('td', { 'class': 'smsmm-chk' }, [
					E('input', {
						'type': 'checkbox',
						'data-ref': m.path || m.index
					})
				]),
				E('td', { 'class': 'smsmm-nr' }, m.number || '--'),
				E('td', { 'class': 'smsmm-when' }, m.timestamp || '--'),
				E('td', {}, fmtState(m.state)),
				E('td', { 'class': 'smsmm-text' }, m.text || '')
			]);
		});

		return E('table', { 'id': 'smsmm-table' }, [
			E('tr', {}, [
				E('th', { 'class': 'smsmm-chk' }, [
					E('input', {
						'type': 'checkbox',
						'title': _('Select all'),
						'click': function(ev) {
							var on = ev.target.checked;
							document.querySelectorAll('#smsmm-table input[data-ref]').forEach(function(cb) {
								cb.checked = on;
							});
						}
					})
				]),
				E('th', {}, _('From')),
				E('th', {}, _('Received')),
				E('th', {}, _('State')),
				E('th', {}, _('Message'))
			])
		].concat(rows));
	},

	render: function(data) {
		var st = data[0] || {};
		var list = data[1] || {};

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('SMS Inbox')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Messages stored on the modem, read through ModemManager.')),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Modem')),
				this.renderStatus(st)
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Messages') + (list.count != null ? ' (' + list.count + ')' : '')),
				this.renderTable(list),
				E('div', { 'class': 'cbi-page-actions' }, [
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'click': ui.createHandlerFn(this, 'handleRefresh')
					}, _('Refresh')),
					' ',
					E('button', {
						'class': 'cbi-button cbi-button-negative',
						'click': ui.createHandlerFn(this, 'handleDelete')
					}, _('Delete selected'))
				])
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
