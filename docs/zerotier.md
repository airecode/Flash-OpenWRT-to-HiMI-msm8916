# Install ZeroTier

ZeroTier gives the stick a flat virtual LAN with your other machines, which is handy when
it sits behind carrier NAT on a SIM.

Tested on `generic-uf02`, OpenWrt 25.12.5, target `msm89xx/msm8916`, apk-tools 3.0.5.

## First: why some packages won't install

This affects ZeroTier and anything else written in C++, so it's worth understanding before
you hit it.

OpenWrt 25.12 uses **apk**, not opkg. A stock image here has only the *architecture* feeds
configured (`aarch64_generic`: base, luci, packages, routing, telephony, video). But
OpenWrt ships the toolchain libraries — `libc`, `libgcc1`, `libstdcpp6`, `libatomic1` — in
the **target** feed, at `targets/<target>/<subtarget>/packages/`.

`msm89xx` is an out-of-tree target. There is no
`downloads.openwrt.org/releases/25.12.5/targets/msm89xx/...`, so those libraries have no
official source. Any C++ package therefore fails like this:

```
ERROR: unable to select packages:
  libatomic1 (no such package):
    required by: zerotier-1.16.0-r1[libatomic1]
  libstdcpp6 (no such package):
    required by: zerotier-1.16.0-r1[libstdcpp6]
```

`libc` and `libgcc1` *are* present on disk — they came with the image — but they aren't in
any index, so apk can't reason about them.

### Two gotchas that will waste your time

**`apk search` silently ignores untrusted feeds.** A package can be missing from
`apk search` and still install fine with `apk add --allow-untrusted`. Never conclude a
package is unavailable from a negative search result while an unsigned feed is enabled.

**`apk add --force-broken-world` reports success without installing anything.** If
dependencies can't be met it "solves" the problem by dropping your request, prints
`OK: N packages`, and writes an unsatisfiable entry into `/etc/apk/world` that nags every
later apk run. Always verify with `apk list --installed`, never the `OK:` line. Clean up a
phantom entry with `apk del <pkg>`.

## Option A: third-party feed (quick)

A community feed for this exact target carries the missing libraries:

```
https://akbar-npj.github.io/msm8916-openwrt/releases/25.12.5/...
```

**Understand what you're accepting.** It is one individual's GitHub Pages site, it
publishes no signing key, and apk will reject it as `UNTRUSTED signature` unless you pass
`--allow-untrusted`. You are installing root-privileged binaries you cannot verify. It is
also sparse — 130 files, mostly kmods for kernel 6.12.94 — so don't expect everything.

If that's an acceptable trade for your threat model:

```bash
B="https://akbar-npj.github.io/msm8916-openwrt/releases/25.12.5"
cat >> /etc/apk/repositories.d/customfeeds.list <<EOF
$B/targets/msm89xx/msm8916/packages/packages.adb
$B/packages/aarch64_generic/base/packages.adb
$B/packages/aarch64_generic/luci/packages.adb
$B/packages/aarch64_generic/packages/packages.adb
EOF

apk update --allow-untrusted
apk add --allow-untrusted zerotier
```

That pulls `libstdcpp6`, `libminiupnpc` and `libnatpmp1` alongside `zerotier`.

Then **comment the feed back out** so it isn't consulted on every future update. Leaving
an unsigned feed permanently enabled widens your exposure for no benefit once the install
is done:

```bash
sed -i 's|^https://akbar-npj|#https://akbar-npj|' /etc/apk/repositories.d/customfeeds.list
apk update
```

A clean `apk update` afterwards shows no `UNTRUSTED signature` warnings. The installed
libraries stay; only the feed is gone.

> On a 391 MB box, `apk update` with all feeds enabled has been observed to trigger a
> reboot — presumably memory pressure. Keep apk operations small, and expect to reconnect.

## Option B: build the libraries yourself

If you'd rather not trust a third party, build `libstdcpp6` and `libatomic1` from the same
OpenWrt tree used to build the image, then install the resulting `.apk` files locally with
`apk add --allow-untrusted ./libstdcpp6-*.apk`. This is the only fully verifiable route.

## Verify the install

```bash
zerotier-one -v     # 1.16.0
zerotier-cli -v     # 1.16.0
```

If `zerotier-one` produces no output or a linker error, `libstdcpp6` didn't actually land —
re-check with `apk list --installed | grep libstdcpp6`.

## Join a network

The package installs **disabled**, with a sample `earth` network in `/etc/config/zerotier`
that you should not join. Point it at your own network ID:

```bash
uci set zerotier.global.enabled='1'
uci -q delete zerotier.earth
uci set zerotier.mynet=network
uci set zerotier.mynet.id='YOUR_16_HEX_NETWORK_ID'
uci commit zerotier
service zerotier enable
service zerotier start
```

Then authorise the new member in your ZeroTier controller — until you do, the node joins
but gets no address.

```bash
zerotier-cli info
zerotier-cli listnetworks
```

`listnetworks` should eventually show `OK` and an assigned IP.

## Routing LAN traffic over ZeroTier

To let ZeroTier peers reach devices behind the stick, put the ZeroTier interface in a
firewall zone and allow forwarding. Find the interface name first (`zt<hex>`):

```bash
ip -4 addr | grep -B2 zt
```

Treat it like any other zone member — a permissive `ACCEPT` zone is the simplest starting
point, but scope it down once it works.

## LuCI frontend

`luci-app-zerotier` is **not** in the official 25.12 feeds. A JavaScript-edition build for
24.10/25.12 exists at [padavs/luci-app-zerotier](https://github.com/padavs/luci-app-zerotier),
published as `.apk` with `SHA256SUMS` — verify the checksum before installing:

```bash
cd /tmp
wget -O zt.apk https://github.com/padavs/luci-app-zerotier/releases/download/v2.2-r31/luci-app-zerotier-2.2-r31.apk
wget -O SHA256SUMS https://github.com/padavs/luci-app-zerotier/releases/download/v2.2-r31/SHA256SUMS
sha256sum -c SHA256SUMS 2>/dev/null | grep luci-app-zerotier
apk add --allow-untrusted ./zt.apk
```

Its dependencies (`jsonfilter`, `libc`, `luci-base`, `zerotier`) are all satisfied once
ZeroTier is installed, so this needs no feed and no force flags. It appears under
**VPN → ZeroTier**.
