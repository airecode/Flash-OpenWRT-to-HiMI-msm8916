# LuCI and SMS

Covers the LuCI web interface, reading/sending SMS on this stick, and why the usual
packaged SMS frontends do not work here. Source for a working frontend is in
[`packages/luci-app-smsmm/`](../packages/luci-app-smsmm/).

Tested on `generic-uf02`, OpenWrt 25.12.5, target `msm89xx/msm8916`.

## LuCI

The OpenWrt images built for this device already include LuCI, served by uhttpd on port 80:

```bash
apk list --installed | grep -E '^(luci|luci-base|uhttpd)-'
service uhttpd status
netstat -ltn | grep ':80'
```

Browse to `http://192.168.1.1/`. If the root password is unset, LuCI logs in as `root` with
an empty password — **set one before exposing the stick to any untrusted network**:

```bash
passwd
```

If LuCI is somehow missing:

```bash
apk update
apk add luci
service uhttpd restart
```

## SMS: the CLI tool

`sms-tool` is in the official feeds and installs cleanly:

```bash
apk add sms-tool
```

The modem on this stick is **internal to the SoC**. ModemManager owns it as `qcom-soc`, and
it exposes WWAN-subsystem character devices, not USB serial:

```
/dev/wwan0at0   (at)   <- ModemManager usually holds this one
/dev/wwan0at1   (at)
/dev/wwan0qmi0  (qmi)
```

There is no `/dev/ttyUSB*` at all. Pass the port explicitly, because `sms_tool` defaults to
`/dev/ttyUSB0`:

```bash
sms_tool -d /dev/wwan0at1 at "ATI"
```

That works and returns the modem identity.

### But sms_tool cannot do SMS here

`sms_tool`'s `recv`, `status` and `send` reopen the port, and that fails on these devices:

```
open(/dev/wwan0at1)
tcgetattr(/dev/wwan0at1)
tcsetattr(/dev/wwan0at1)
reopen(/dev/wwan0at1)
failed tcsetattr(/dev/wwan0at1): Bad file descriptor
```

This is **not** contention with ModemManager — it fails identically with ModemManager
stopped. Plain `at` passthrough works because it doesn't reopen; everything that does
reopen breaks. So `sms_tool` is fine for AT pokes and useless for messaging on this stick.

### And the packaged LuCI SMS apps won't install

- `luci-app-sms-tool` / `luci-app-sms-tool-js` are not in the official 25.12 feeds.
- The upstream `.apk` at [4IceG/luci-app-sms-tool-js](https://github.com/4IceG/luci-app-sms-tool-js)
  hard-depends on `comgt`, `kmod-usb-serial` and `kmod-usb-serial-option`. None exist for
  `msm89xx`, and none ever will: this stick is a USB **gadget** (it presents itself as a
  network adapter), so only `kmod-usb-gadget-*` were built. USB-serial modem drivers would
  be dead code. Those dependencies come from the package targeting routers with plug-in
  dongles.
- `luci-app-atcommands` only ships 2024-era `.ipk`, incompatible with apk-tools 3.

Forcing it in with `--force-broken-world` does **not** work — see the warning in
[`zerotier.md`](zerotier.md#two-gotchas-that-will-waste-your-time). It prints `OK` and
installs nothing.

## SMS: what actually works

**ModemManager**, which is already installed and owns the modem. It speaks SMS natively:

```bash
mmcli -m 0 --messaging-status
mmcli -m 0 --messaging-list-sms
mmcli -s /org/freedesktop/ModemManager1/SMS/1
mmcli -m 0 --messaging-create-sms="number=+123456789,text=hello"
mmcli -s /org/freedesktop/ModemManager1/SMS/1 --send
mmcli -m 0 --messaging-delete-sms=1
```

Add `-J` to any of these for JSON output, which this build supports and which is far more
robust than scraping the text form.

All of it requires a SIM. With an empty slot you get:

```bash
$ ubus call network.interface.modem status | grep -A3 errors
    "errors": [
        {
            "subsystem": "modemmanager",
            "code": "MM_FAILED_REASON_SIM_MISSING"
```

and `mmcli` replies `error: modem not enabled yet`.

## luci-app-smsmm — a LuCI SMS frontend that works here

Because nothing packaged fits, this repo ships a small purpose-built app. It talks to
ModemManager through a narrow rpcd backend rather than shelling out to `sms_tool`, and it
installs as **plain files — no package, no feed, no force flags**.

Source and installer: [`packages/luci-app-smsmm/`](../packages/luci-app-smsmm/)

```bash
# on the stick
cd /tmp
wget -O smsmm.tar.gz https://github.com/airecode/Flash-OpenWRT-to-HiMI-msm8916/raw/main/packages/luci-app-smsmm/luci-app-smsmm.tar.gz
tar xzf smsmm.tar.gz -C /
chmod 755 /usr/libexec/rpcd/luci.smsmm
rm -f /tmp/luci-indexcache*
service rpcd restart
```

Or copy the five files by hand — see that directory's README.

It appears under **Modem → SMS**, with an Inbox (list, select, delete) and a Send page
(number validation, live GSM-7/UCS-2 part counter).

### Verify the backend without a browser

```bash
ubus -v list luci.smsmm          # should list status, list_sms, send_sms, delete_sms
ubus call luci.smsmm status
```

`status` returns modem state, SIM, operator, registration, signal, IMEI and a
`messaging_ready` flag. With no SIM you get a clean, structured answer rather than an
error:

```json
{
	"ok": true,
	"state": "failed",
	"failed_reason": "sim-missing",
	"messaging_ready": false
}
```

If `ubus -v list luci.smsmm` shows nothing, the backend isn't registered: check it is
executable and that `service rpcd restart` ran.

### Keeping it across a sysupgrade

These files aren't package-managed, so sysupgrade drops them unless listed:

```bash
cat > /lib/upgrade/keep.d/luci-app-smsmm <<'EOF'
/usr/libexec/rpcd/luci.smsmm
/usr/share/rpcd/acl.d/luci-app-smsmm.json
/usr/share/luci/menu.d/luci-app-smsmm.json
/www/luci-static/resources/view/smsmm/inbox.js
/www/luci-static/resources/view/smsmm/send.js
EOF
```

## Configuring the modem for a SIM

The `modem` interface uses the `modemmanager` protocol. Set your carrier's APN — the
default `internet` is a generic guess and is wrong for many networks:

```bash
uci set network.modem.apn='YOUR_CARRIER_APN'
uci set network.modem.auth='none'          # or pap / chap, with username+password
uci set network.modem.pdptype='ipv4v6'
uci set network.modem.auto='1'
uci commit network
ifup modem
```

For a PIN-locked SIM add `uci set network.modem.pincode='1234'`.

`luci-proto-modemmanager` ships with these images, so the modem is configurable from
LuCI under **Network → Interfaces**. `modemmanager-rpcd` (official feed) adds the ubus
bridge if you want modem state exposed to other LuCI apps:

```bash
apk add modemmanager-rpcd
```

Check progress with:

```bash
mmcli -m 0 | grep -E 'state|signal|operator'
```

`state: registered` or `connected` means messaging and data are available.
