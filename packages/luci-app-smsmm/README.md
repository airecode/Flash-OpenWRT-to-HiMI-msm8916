# luci-app-smsmm

A small LuCI frontend for reading and sending SMS on the HiMI MSM8916 stick, driving
**ModemManager** instead of `sms_tool`.

Appears in LuCI under **Modem → SMS**, with an Inbox (list / select / delete) and a Send
page (number validation, live GSM-7 vs UCS-2 part counter).

## Why this exists

`sms_tool` and its packaged LuCI frontends do not work on this device:

- The modem is internal to the SoC and exposes WWAN-subsystem character devices
  (`/dev/wwan0at0`, `/dev/wwan0at1`), not `/dev/ttyUSB*`. `sms_tool`'s `recv`/`status`/`send`
  reopen the port and fail with `failed tcsetattr: Bad file descriptor`. Plain `at`
  passthrough works; anything that reopens does not. This is not ModemManager contention —
  it fails with ModemManager stopped too.
- `luci-app-sms-tool-js` hard-depends on `comgt`, `kmod-usb-serial` and
  `kmod-usb-serial-option`, which do not exist for `msm89xx` and never will — the stick is
  a USB *gadget*, so only `kmod-usb-gadget-*` were ever built.

ModemManager already owns the modem and speaks SMS natively, so this app wraps that.

See [`docs/luci-and-sms.md`](../../docs/luci-and-sms.md) for the full background.

## Install

From the stick, with a working uplink:

```bash
cd /tmp
wget -O smsmm.tar.gz https://github.com/airecode/Flash-OpenWRT-to-HiMI-msm8916/raw/main/packages/luci-app-smsmm/luci-app-smsmm.tar.gz
tar xzf smsmm.tar.gz -C /
chmod 755 /usr/libexec/rpcd/luci.smsmm
rm -f /tmp/luci-indexcache*
service rpcd restart
```

Or run [`install.sh`](install.sh) from a checkout on the stick.

No package manager, no feed, no `--force-*` flags — these are plain files.

`files/` is canonical; `luci-app-smsmm.tar.gz` is generated from it purely so the stick can
install in one `wget`. Regenerate it after editing anything under `files/`:

```bash
cd packages/luci-app-smsmm/files && tar czf ../luci-app-smsmm.tar.gz usr www
```

### Files

| Path | Purpose |
|---|---|
| `/usr/libexec/rpcd/luci.smsmm` | rpcd backend (shell + jshn), ubus object `luci.smsmm` |
| `/usr/share/rpcd/acl.d/luci-app-smsmm.json` | ACL: read `status`/`list_sms`, write `send_sms`/`delete_sms` |
| `/usr/share/luci/menu.d/luci-app-smsmm.json` | menu entries |
| `/www/luci-static/resources/view/smsmm/inbox.js` | Inbox view |
| `/www/luci-static/resources/view/smsmm/send.js` | Send view |

### Survive a sysupgrade

Not being package-managed, these are dropped by sysupgrade unless listed:

```bash
printf '%s\n' \
  /usr/libexec/rpcd/luci.smsmm \
  /usr/share/rpcd/acl.d/luci-app-smsmm.json \
  /usr/share/luci/menu.d/luci-app-smsmm.json \
  /www/luci-static/resources/view/smsmm/inbox.js \
  /www/luci-static/resources/view/smsmm/send.js \
  > /lib/upgrade/keep.d/luci-app-smsmm
```

## Backend API

```bash
ubus -v list luci.smsmm
ubus call luci.smsmm status
ubus call luci.smsmm list_sms
ubus call luci.smsmm send_sms '{"number":"+123456789","text":"hello"}'
ubus call luci.smsmm delete_sms '{"ref":"1"}'
```

`status` returns modem state, SIM, operator, registration, signal, IMEI and
`messaging_ready`. Failures come back as `{"ok":false,"error":"..."}` with ModemManager's
own message, rather than an exception — with no SIM you get
`{"ok":false,"error":"modem not enabled yet"}`.

## Design notes

- Everything goes through `mmcli -J`. JSON output works on this build and is far more
  robust than parsing mmcli's text form. The modem index is resolved at runtime from
  `mmcli -L -J`, not hardcoded.
- **Input is never interpolated into a command unvalidated.** Message bodies are passed via
  `--messaging-create-sms-with-text=<file>`, so text never touches a command line at all.
  Numbers must match `^\+?[0-9]{3,20}$`. SMS references must be an integer or a
  `/org/freedesktop/ModemManager1/SMS/N` path.
- The ACL splits read from write, so a read-only LuCI user can browse the inbox without
  being able to send or delete.
- Each message is serialised in a subshell. jshn keeps one global document, so parsing a
  message with `json_init` inside the loop would wipe the reply being built — the envelope
  is assembled directly instead.

## Tests

Run from the repository root; needs only node, no device:

```bash
node packages/luci-app-smsmm/tests/render-harness.js
node packages/luci-app-smsmm/tests/segmentation-test.js
```

`render-harness.js` stubs LuCI's `E()`, `_()`, `ui`, `rpc` and `L`, then drives each view's
`render()` across seven payload shapes (no SIM, registered with messages, empty inbox, hard
backend failure) to catch runtime errors a syntax check misses.
`segmentation-test.js` checks 13 GSM-7/UCS-2 cases including the 160/161 and 70/71
boundaries and extended-set characters that cost two septets.

## Status

Verified on real hardware: ubus registration and all four methods, the live `status`
payload, structured error handling, and rejection of command-injection and path-traversal
attempts in `send_sms`/`delete_sms`.

**Verified against a live SIM** as well: with a card inserted and the modem registered,
`status` reports `messaging_ready: true`, and `list_sms` returns real messages with
`number`, `text`, `timestamp`, `state` and `pdu_type` all parsed correctly from
`mmcli -s <path> -J`.

Sending has not been exercised end-to-end (no message was actually transmitted during
testing), so `send_sms` is the one path still unproven on hardware. Its validation and
error handling are tested; what's untested is a real delivery.

## Credits

Structure follows [luci-app-sms-tool-js](https://github.com/4IceG/luci-app-sms-tool-js) by
Rafał Wabik (IceG), GPL-3.0 — the modem access layer is rewritten for ModemManager.

## Licence

GPL-3.0, matching the project it is modelled on.
