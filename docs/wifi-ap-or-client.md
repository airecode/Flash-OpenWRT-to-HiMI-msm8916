# Access point or WiFi client — switching between them

The stick has one radio and it **cannot do both at once**, so you pick one:

- **Access point** — the radio serves clients, and the **SIM modem** is the uplink.
  This is the 4G-hotspot configuration most people want.
- **WiFi client** — the radio joins an existing network as the **uplink**, and the SIM
  becomes a backup route. No WiFi for clients; they come in over USB.

[`packages/wifi-mode/wifi-mode`](../packages/wifi-mode/wifi-mode) flips between the two in
one command, including repointing the default route.

Tested on `generic-uf02`, OpenWrt 25.12.5, target `msm89xx/msm8916`.

## Why you can't have both

```bash
iw phy phy0 info | grep -A3 combination
```

```
interface combinations are not supported
```

The WCN3620 driver advertises no valid interface combination. Supported modes are IBSS,
managed, AP, AP/VLAN, monitor and mesh — but only **one at a time**. So the stick cannot be
a WiFi repeater, and switching to AP mode necessarily gives up a WiFi client uplink.

## Install

```bash
# on the stick
wget -O /usr/bin/wifi-mode https://github.com/airecode/Flash-OpenWRT-to-HiMI-msm8916/raw/main/packages/wifi-mode/wifi-mode
chmod 755 /usr/bin/wifi-mode
```

It expects two `wifi-iface` sections, `ap0` and `sta0`, with exactly one enabled. Create
them once — substitute your own SSIDs and keys:

```bash
uci -q delete wireless.wifinet0        # or whatever your current section is called

uci set wireless.ap0=wifi-iface
uci set wireless.ap0.device='radio0'
uci set wireless.ap0.mode='ap'
uci set wireless.ap0.network='lan'
uci set wireless.ap0.ssid='YOUR_HOTSPOT_SSID'
uci set wireless.ap0.encryption='psk2'
uci set wireless.ap0.key='YOUR_HOTSPOT_KEY'
uci set wireless.ap0.ieee80211w='0'
uci set wireless.ap0.disabled='0'

uci set wireless.sta0=wifi-iface
uci set wireless.sta0.device='radio0'
uci set wireless.sta0.mode='sta'
uci set wireless.sta0.network='wwan'
uci set wireless.sta0.ssid='YOUR_UPSTREAM_SSID'
uci set wireless.sta0.encryption='psk2'
uci set wireless.sta0.key='YOUR_UPSTREAM_KEY'
uci set wireless.sta0.ieee80211w='0'
uci set wireless.sta0.disabled='1'

uci commit wireless
```

Keeping two sections rather than rewriting one means each mode keeps its own credentials —
switching never loses the other network's key.

`ieee80211w='0'` is mandatory in **both** — see
[wifi-client-wan.md](wifi-client-wan.md#2-the-pmf--80211w-trap).

The client uplink interface must also exist:

```bash
uci set network.wwan=interface
uci set network.wwan.proto='dhcp'
uci set network.wwan.device='phy0-sta0'
uci commit network
```

> **Check this after editing wireless in LuCI.** LuCI has been observed to strip
> `network.wwan` back to a bare `config interface 'wwan'` with no `proto` and no `device`,
> which silently breaks client mode, and to drop `network.modem.auto`.

## Use

```bash
wifi-mode ap                      # AP for clients, SIM as uplink
wifi-mode sta                     # join upstream as uplink, SIM as backup
wifi-mode sta "<ssid>" "<key>"    # same, and update the stored upstream creds
wifi-mode status                  # what's active and where the default route points
```

```
$ wifi-mode status
mode:      ap
ap ssid:   my-hotspot
bridged:   yes (br-lan)
radio dev: phy0-ap0 present
modem:     up (signal quality: 63%)
uplink:    default via 10.x.x.x dev wwan0 proto static src 10.x.x.x metric 10
```

What each mode sets:

| | `ap` | `sta` |
|---|---|---|
| radio netdev | `phy0-ap0`, bridged into `br-lan` | `phy0-sta0`, in `wwan` |
| clients | DHCP from the `lan` pool | none (USB only) |
| primary uplink | modem, `metric=10` | `wwan`, `metric=10` |
| backup uplink | none | modem, `metric=20` |
| `wwan.auto` | `0` | `1` |

In client mode both default routes coexist, so failover is real:

```
default via 192.168.0.1    dev phy0-sta0  metric 10
default via 10.x.x.x       dev wwan0      metric 20
```

If you don't want the SIM burning data as a backup, `ifdown modem` after switching, or set
`uci set network.modem.auto='0'`.

## AP mode: clients associate but get no IP

The single most common mistake. When you change the `wifi-iface` from `sta` to `ap`, the
`network` option stays pointing at `wwan`:

```
config wifi-iface 'ap0'
        option mode 'ap'
        option network 'wwan'      # <-- wrong: that's the DHCP *client* interface
```

`wwan` has no address and no DHCP server, so `phy0-ap0` never joins `br-lan` and clients
have nothing to lease from. It must be `network 'lan'`. Verify the bridge, not the config:

```bash
ls /sys/class/net/br-lan/lower_*
```

Both `phy0-ap0` and `usb0` must appear. `wifi-mode ap` sets this correctly.

## SIM gotchas

These cost the most time, so they're worth reading before debugging.

**The SIM is only read at cold init.** Insert a card into a running stick and it stays
invisible — `MM_FAILED_REASON_SIM_MISSING` — no matter how many times you `ifup modem`.
Restarting ModemManager does **not** help either (and on a 391 MB box it has been observed
to take the whole system down). **Reboot.** After a boot with the card present, the modem
registers on its own and survives wifi mode switches fine, coming back in about 9 seconds.

**Do not set `ipv4v6`.** With `pdptype`/`iptype` set to `ipv4v6`, netifd tries to configure
an initial EPS bearer and this modem's 2015-vintage firmware fails:

```
netifd: modem: Deleting inital EPS bearer...
Error: MM_INIT_EPS_BEARER_SET_FAILED
```

Use IPv4 only:

```bash
uci set network.modem.iptype='ipv4'
uci -q delete network.modem.pdptype
uci commit network
```

**The ModemManager index is not stable.** After a reset the modem moved from `/Modem/0` to
`/Modem/1`. Never hardcode `mmcli -m 0` in a script — resolve it:

```bash
mmcli -L | sed -n 's|.*/Modem/\([0-9]\+\).*|\1|p' | head -1
```

**Set your APN.** The default `internet` is a generic guess; it happens to work on some
carriers but not all. See [luci-and-sms.md](luci-and-sms.md#configuring-the-modem-for-a-sim).

## Troubleshooting

**`wifi-mode: wireless.ap0 missing`** — you haven't created the two sections; see Install.

**`upstream SSID not set`** — `wifi-mode sta` refuses to switch to a placeholder SSID. Pass
credentials: `wifi-mode sta "<ssid>" "<key>"`.

**`wwan still down after 45s`** in client mode — association or DHCP failed. Check
`logread | grep wpa_supplicant`. If you see `Failed to configure IGTK`, PMF is enabled
somewhere: confirm `ieee80211w='0'` and `encryption='psk2'`.

**Clients get an IP but no internet** — no uplink. `wifi-mode status` shows `uplink: none`.
In AP mode that means the SIM isn't connected; see the SIM gotchas above.

**First ping after a switch is lost** — normal on a cellular uplink; it's first-packet
warmup, not a fault. Send more than two.

## Editing the script from Windows

Write **LF** line endings. busybox ash cannot run a script containing `\r` and fails with
a misleading `syntax error: unexpected "elif"`. The repo's `.gitattributes` pins LF for
`*.sh` and this script, but an editor or a Python rewrite can still reintroduce CRLF —
check it.

On the stick — busybox here has no `od`, but it does have `awk`:

```bash
awk '/\r/ { n++ } END { print n+0 }' /usr/bin/wifi-mode    # must be 0
```

On the Windows host, before copying:

```bash
od -An -tx1 wifi-mode | tr ' ' '\n' | grep -c '^0d'        # must be 0
```

To strip them: `tr -d '\r' < wifi-mode > tmp && mv tmp wifi-mode`
