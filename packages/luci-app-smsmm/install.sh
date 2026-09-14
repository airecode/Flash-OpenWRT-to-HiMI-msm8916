#!/bin/sh
# Install luci-app-smsmm on the stick.
#
# Run this ON the device (not on the Windows host), from a checkout of this
# repository or from the extracted tarball directory:
#
#   sh packages/luci-app-smsmm/install.sh
#
# Installs plain files only - no package manager, no feeds, no --force flags.
set -e

SRC="$(dirname "$0")/files"

if [ ! -d "$SRC" ]; then
	echo "error: $SRC not found - run this from the repository checkout" >&2
	exit 1
fi

if [ ! -x /usr/bin/mmcli ]; then
	echo "error: mmcli not found. Install ModemManager first: apk add modemmanager" >&2
	exit 1
fi

if [ ! -f /usr/share/libubox/jshn.sh ]; then
	echo "error: jshn.sh not found (libubox missing?)" >&2
	exit 1
fi

echo "installing files..."
mkdir -p /usr/libexec/rpcd \
         /usr/share/rpcd/acl.d \
         /usr/share/luci/menu.d \
         /www/luci-static/resources/view/smsmm

cp "$SRC/usr/libexec/rpcd/luci.smsmm"                        /usr/libexec/rpcd/
cp "$SRC/usr/share/rpcd/acl.d/luci-app-smsmm.json"           /usr/share/rpcd/acl.d/
cp "$SRC/usr/share/luci/menu.d/luci-app-smsmm.json"          /usr/share/luci/menu.d/
cp "$SRC/www/luci-static/resources/view/smsmm/inbox.js"      /www/luci-static/resources/view/smsmm/
cp "$SRC/www/luci-static/resources/view/smsmm/send.js"       /www/luci-static/resources/view/smsmm/

chmod 755 /usr/libexec/rpcd/luci.smsmm

echo "marking files to survive sysupgrade..."
mkdir -p /lib/upgrade/keep.d
cat > /lib/upgrade/keep.d/luci-app-smsmm <<'EOF'
/usr/libexec/rpcd/luci.smsmm
/usr/share/rpcd/acl.d/luci-app-smsmm.json
/usr/share/luci/menu.d/luci-app-smsmm.json
/www/luci-static/resources/view/smsmm/inbox.js
/www/luci-static/resources/view/smsmm/send.js
EOF

echo "clearing LuCI caches and restarting rpcd..."
rm -f /tmp/luci-indexcache* 2>/dev/null || true
rm -rf /tmp/luci-modulecache 2>/dev/null || true
/etc/init.d/rpcd restart >/dev/null 2>&1

# rpcd needs a moment to re-enumerate its plugins.
i=0
while [ $i -lt 10 ]; do
	if ubus -v list luci.smsmm >/dev/null 2>&1; then
		break
	fi
	sleep 1
	i=$((i + 1))
done

if ubus -v list luci.smsmm >/dev/null 2>&1; then
	echo
	echo "installed. ubus object registered:"
	ubus -v list luci.smsmm
	echo
	echo "modem status:"
	ubus call luci.smsmm status 2>&1 || true
	echo
	echo "Open LuCI and look under Modem -> SMS."
else
	echo "error: luci.smsmm did not register with rpcd." >&2
	echo "check: ls -l /usr/libexec/rpcd/luci.smsmm && logread | grep rpcd" >&2
	exit 1
fi
