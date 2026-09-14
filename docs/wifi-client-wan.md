# Use the WiFi radio as a WAN client

The stick has one 2.4 GHz radio. This turns it into a **station (client)** that joins an
existing WiFi network and uses it as the uplink, while `br-lan` keeps serving the USB host.
Useful when there is no SIM, or as a cheap failover next to the cellular modem.

Everything below was done on real hardware: `generic-uf02`, OpenWrt 25.12.5, target
`msm89xx/msm8916`, kernel 6.12.94.

> **Read the PMF section before you start.** On this SoC a client link will associate and
> then immediately drop itself unless you disable 802.11w. That single setting is the
> difference between "works" and "silently reconnects forever".

> **The radio cannot be an AP and a client at the same time** — `iw phy phy0 info` reports
> `interface combinations are not supported`. Following this page gives up WiFi for local
> clients. If you want to flip between the two setups, use
> [wifi-ap-or-client.md](wifi-ap-or-client.md) and the `wifi-mode` script instead of
> editing config by hand.

## 1. Create the station interface

`wwan` is the conventional name for a WiFi-client uplink on OpenWrt. It is a DHCP client
on the radio's station netdev:

```bash
uci set network.wwan=interface
uci set network.wwan.proto='dhcp'
uci set network.wwan.device='phy0-sta0'
uci commit network
```

Then the radio side. Replace the SSID and key with your own:

```bash
uci set wireless.wifinet0=wifi-iface
uci set wireless.wifinet0.device='radio0'
uci set wireless.wifinet0.mode='sta'
uci set wireless.wifinet0.network='wwan'
uci set wireless.wifinet0.ssid='YOUR_UPSTREAM_SSID'
uci set wireless.wifinet0.encryption='psk2'
uci set wireless.wifinet0.key='YOUR_UPSTREAM_PASSWORD'
uci set wireless.wifinet0.ieee80211w='0'
uci commit wireless
wifi reload
```

## 2. The PMF / 802.11w trap

This is the part that costs hours if you don't know it.

The WCNSS wifi driver on MSM8916 **cannot install an IGTK** — the group key that
Protected Management Frames (802.11w) require. Any encryption mode that negotiates PMF
will associate successfully and then tear itself down:

```
phy0-sta0: RX AssocResp from xx:xx:xx:xx:xx:xx (capab=0x1411 status=0 aid=9)
phy0-sta0: associated
nl80211: kernel reports: key setting validation failed
phy0-sta0: WPA: Failed to configure IGTK to the driver
phy0-sta0: RSN: Failed to configure IGTK
phy0-sta0: deauthenticating from xx:xx:xx:xx:xx:xx by local choice (Reason: 1=UNSPECIFIED)
```

Note `by local choice` — the AP is fine, the stick is rejecting its own connection.

Behaviour per `encryption` value against an AP advertising `WPA PSK / SAE (CCMP)`
(i.e. WPA2/WPA3 mixed mode, very common on ISP routers):

| `encryption` | Result |
|---|---|
| `sae` | Fails at authentication: `CTRL-EVENT-AUTH-REJECT ... auth_type=3 status_code=30` |
| `sae-mixed` | Associates, then dies on `Failed to configure IGTK` |
| `psk2` + `ieee80211w='0'` | **Works** |

So: **use `psk2` and set `ieee80211w='0'` explicitly.** WPA3 is not usable in client mode
on this hardware. If your upstream AP is WPA3-only, you cannot join it with this radio —
enable WPA2 or a mixed mode on the AP.

A confusing symptom while this is broken: `iwinfo` looks half-connected. It reports the
right ESSID and `Link Quality: 70/70`, but `Signal: 0 dBm`, `Encryption: none`, and the
"Access Point" MAC is the stick's *own* address. Trust `logread`, not `iwinfo`.

## 3. Put the uplink in the WAN firewall zone

Without this you get an IP but no NAT, so LAN clients still can't reach anything. On a
stock image `wwan` is usually already listed — check before adding:

```bash
uci show firewall | grep 'zone\[1\]'
```

You want `wwan` in the `wan` zone's `network` list, with `masq='1'`:

```bash
uci add_list firewall.@zone[1].network='wwan'
uci commit firewall
service firewall restart
```

## 4. Verify

```bash
ifup wwan
sleep 10
ubus call network.interface.wwan status | grep -E '"up"|"address"'
ip -4 route
ping -c2 1.1.1.1
```

Expected: `"up": true`, an address from the upstream subnet, and a default route via the
upstream gateway.

Confirm NAT works for LAN clients by sourcing from the LAN address:

```bash
ping -c2 -I 192.168.1.1 1.1.1.1
```

## 5. Watch for a subnet collision

Many ISP routers — Fiberhome units in particular — use `192.168.1.1/24`, which is also the
stick's default LAN. If the upstream DHCP lease lands in the same subnet as `br-lan` you
get two interfaces on one subnet and routing breaks in confusing ways.

This is the same hazard the main README covers in *Address clash — read this before
debugging anything*, and the same fix applies: move the stick's LAN off `192.168.1.0/24`.
If you already followed that advice and the LAN is on `192.168.100.1`, you are clear.

Check what the uplink actually got:

```bash
ip -4 addr show phy0-sta0
```

If it collides, renumber the LAN — note the prefix length, or you hit the netmask trap the
README describes:

```bash
uci -q delete network.lan.ipaddr
uci add_list network.lan.ipaddr='192.168.100.1/24'
uci commit network
service network reload
service dnsmasq restart
```

**This drops your connection** — you are talking to the stick over `br-lan`. Reconnect on
the new address and expect to renew DHCP on the host.

## 6. Coexisting with the cellular modem

If you also run the SIM modem, set explicit route metrics so failover is deterministic
instead of whichever came up last. Lower metric wins:

```bash
# cellular primary, wifi client as backup
uci set network.modem.metric='10'
uci set network.wwan.metric='20'
uci commit network
```

Swap the numbers to prefer the WiFi uplink. Apply with `ifup wwan` (and `ifup modem`),
then confirm with `ip -4 route` that the metrics appear.

## Troubleshooting

**Associates then disconnects in a loop, `auth_failures` climbing.** PMF. See section 2.

**`CTRL-EVENT-SSID-TEMP-DISABLED ... reason=CONN_FAILED`.** wpa_supplicant has
blacklisted the AP after repeated failures; it retries with growing backoff. Fix the
underlying cause, then `wifi reload`.

**Interface `up: false` with good signal.** The radio associated but DHCP never completed.
Check `logread | grep udhcpc`.

**No default route at all.** `wwan` never came up. Check `ubus call network.interface.wwan status`
for an `errors` array.

**Clock is wildly wrong after first connect.** Expected — the stick has no RTC battery and
had no internet to sync against. Once the uplink works, `service sysntpd restart` fixes it.
A wrong clock breaks HTTPS and `apk`, so do this before installing packages.

**Config survives reboot?** Yes, if you `uci commit`. Verify with
`uci get wireless.wifinet0.encryption` after a reboot.
