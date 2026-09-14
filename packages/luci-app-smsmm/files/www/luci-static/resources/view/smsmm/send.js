'use strict';
'require view';
'require rpc';
'require ui';

/*
	luci-app-smsmm - send SMS via ModemManager
	See inbox.js for why this does not use sms_tool on this device.
*/

var callStatus = rpc.declare({
	object: 'luci.smsmm',
	method: 'status'
});

var callSendSMS = rpc.declare({
	object: 'luci.smsmm',
	method: 'send_sms',
	params: [ 'number', 'text' ]
});

document.head.append(E('style', { 'type': 'text/css' }, `
#smsmm-body { width: 100%; max-width: 46em; min-height: 8em; font-family: inherit; }
#smsmm-number { width: 100%; max-width: 20em; }
.smsmm-counter { color: var(--text-color-low, #666); font-size: 90%; margin-top: .3em; }
.smsmm-counter.over { color: var(--color-high, #c00); font-weight: bold; }
`));

// GSM-7 is 160 chars/part, 153 when concatenated. Anything outside the basic
// set forces UCS-2: 70 chars/part, 67 concatenated. This is an estimate shown
// to the user, not a hard limit - the modem does the real segmentation.
var GSM7 = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
var GSM7_EXT = "^{}\\[~]|€";

function isGsm7(s) {
	for (var i = 0; i < s.length; i++)
		if (GSM7.indexOf(s[i]) < 0 && GSM7_EXT.indexOf(s[i]) < 0)
			return false;
	return true;
}

function estimate(text) {
	if (!text.length)
		return { parts: 0, per: 160, used: 0, enc: 'GSM-7' };

	var gsm = isGsm7(text);
	var used = text.length;

	if (gsm) {
		// Extended-set characters occupy two septets each.
		for (var i = 0; i < text.length; i++)
			if (GSM7_EXT.indexOf(text[i]) >= 0)
				used++;
	}

	var single = gsm ? 160 : 70;
	var multi  = gsm ? 153 : 67;
	var parts  = (used <= single) ? 1 : Math.ceil(used / multi);

	return {
		parts: parts,
		per: (parts > 1) ? multi : single,
		used: used,
		enc: gsm ? 'GSM-7' : 'UCS-2'
	};
}

return view.extend({
	load: function() {
		return L.resolveDefault(callStatus(), {});
	},

	handleSend: function() {
		var nr = document.getElementById('smsmm-number');
		var body = document.getElementById('smsmm-body');

		var number = (nr.value || '').replace(/[\s()-]/g, '');
		var text = body.value || '';

		if (!/^\+?[0-9]{3,20}$/.test(number)) {
			nr.focus();
			return ui.addNotification(null,
				E('p', _('Enter a valid phone number (digits, optionally starting with +).')), 'warning');
		}

		if (!text.length) {
			body.focus();
			return ui.addNotification(null, E('p', _('The message is empty.')), 'warning');
		}

		if (text.length > 1600)
			return ui.addNotification(null,
				E('p', _('The message is too long (limit 1600 characters).')), 'warning');

		var est = estimate(text);
		if (est.parts > 1 && !confirm(_('This message will be sent as %d parts. Continue?').format(est.parts)))
			return;

		ui.showModal(_('Sending'), [ E('p', { 'class': 'spinning' }, _('Handing the message to the modem…')) ]);

		return callSendSMS(number, text).then(function(res) {
			ui.hideModal();

			if (!res || res.ok === false) {
				return ui.addNotification(null, E('p', [
					E('strong', {}, _('Send failed') + ': '),
					(res && res.error) ? res.error : _('unknown error')
				]), 'error');
			}

			body.value = '';
			document.getElementById('smsmm-count').textContent = '';
			ui.addNotification(null, E('p', _('Message sent to %s.').format(number)), 'info');
		}, function(err) {
			ui.hideModal();
			ui.addNotification(null, E('p', _('Send failed') + ': ' + err), 'error');
		});
	},

	renderWarning: function(st) {
		if (!st || st.ok === false) {
			return E('div', { 'class': 'alert-message warning' },
				E('p', {}, (st && st.error) ? st.error : _('ModemManager did not return a modem.')));
		}

		if (st.messaging_ready)
			return E('div', { 'class': 'cbi-value-description' },
				_('Modem registered on %s.').format(st.operator || _('unknown operator')));

		var why = (st.failed_reason && st.failed_reason != '--') ? st.failed_reason : (st.state || '--');

		return E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [
				E('strong', {}, _('Messaging unavailable') + ': '), why, '. ',
				(st.failed_reason == 'sim-missing')
					? _('Insert a SIM card; sending will fail until then.')
					: _('The modem must be registered before a message can be sent.')
			])
		]);
	},

	render: function(st) {
		var self = this;

		var counter = E('div', { 'class': 'smsmm-counter', 'id': 'smsmm-count' }, '');

		var body = E('textarea', {
			'id': 'smsmm-body',
			'placeholder': _('Message text'),
			'input': function(ev) {
				var est = estimate(ev.target.value);
				if (!est.parts) {
					counter.textContent = '';
					counter.classList.remove('over');
					return;
				}
				counter.textContent = _('%d characters · %s · %d part(s)')
					.format(est.used, est.enc, est.parts);
				counter.classList.toggle('over', ev.target.value.length > 1600);
			}
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Send SMS')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Send a text message through ModemManager.')),

			E('div', { 'class': 'cbi-section' }, [
				this.renderWarning(st),

				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Recipient')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('input', {
							'type': 'text',
							'id': 'smsmm-number',
							'placeholder': '+1234567890',
							'spellcheck': 'false'
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('Digits only, optionally with a leading + and country code.'))
					])
				]),

				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Message')),
					E('div', { 'class': 'cbi-value-field' }, [ body, counter ])
				])
			]),

			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'cbi-button cbi-button-positive',
					'click': ui.createHandlerFn(self, 'handleSend')
				}, _('Send'))
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
