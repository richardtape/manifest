#!/usr/bin/env bash
# THE ENTIRE PRIVILEGED SURFACE OF THE PLATFORM — four steps, all reversible by
# host-undo.sh. Run as: make host-setup
#
# LARAVEL VALET IS NEVER TOUCHED. Its /etc/resolver/test, its dnsmasq on port 53
# and its nginx on 127.0.0.1:80/443 are left exactly as they are; step 2 is scoped
# to manifest.internal and step 1 gives Caddy a DIFFERENT address to own.
set -euo pipefail
cd "$(dirname "$0")/../.."
. infra/lib/common.sh

[ "$(id -u)" -eq 0 ] || { echo "run via: make host-setup"; exit 1; }

# 1. The loopback aliases — BOTH of them since P6a (R3): EDGE_IP carries §12's
#    internal listener and PUBLIC_EDGE_IP the public one. Lost on every reboot; step 4's
#    boot job puts them back, and `make up` still does if that job is ever missing.
#    Valet keeps 127.0.0.1 and is untouched by either.
for ip in "$EDGE_IP" "$PUBLIC_EDGE_IP"; do
  if ifconfig lo0 | grep -q "inet $ip"; then
    echo "1/4  $ip already on lo0"
  else
    ifconfig lo0 alias "$ip" up
    echo "1/4  added $ip to lo0"
  fi
done

# 2. The resolver, scoped to manifest.internal — NOT to all of .internal, which
#    would break Docker's own host.docker.internal and gateway.docker.internal.
install -m 644 "infra/host/resolver-$ZONE" "/etc/resolver/$ZONE"
echo "2/4  installed /etc/resolver/$ZONE"

# 3. Trust Caddy's internal CA. THIS PROMPTS FOR A PASSWORD EVEN UNDER sudo —
#    §21 calls it "one automated step, not a manual dance"; it is automatable but
#    it is not silent, and D12 should not be read as claiming otherwise (S7).
[ -f "$CA_FILE" ] || { echo "$CA_FILE missing — run \`make seed\` first"; exit 1; }
security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$CA_FILE"
echo "3/4  trusted $CA_FILE in the System keychain"

# 4. THE EDGE'S RELAYS, AND THE BOOT JOB THAT LOADS THEM (2026-11-24). Docker Desktop 4.97+
#    cannot publish 80 or 443 on a loopback alias (infra/lib/common.sh says why), so launchd
#    holds those three sockets — on OUR two addresses only — and hands each connection to
#    `nc`, running as nobody, which forwards it to the high port Docker publishes on
#    127.0.0.1. No process of ours runs as root.
#
#    THE RELAYS ARE NOT IN /Library/LaunchDaemons, DELIBERATELY. launchd loads that
#    directory at boot, before anything has put the aliases back, and a socket on an address
#    lo0 does not have cannot be made. ONE job lives there — $EDGE_BOOT_LABEL — which adds
#    both aliases and THEN loads the relays from $EDGE_RELAY_DIR, in that order, at every
#    boot. This step runs the same lines now.
install -d -m 755 -o root -g wheel "$EDGE_RELAY_DIR"
edge_relays | while IFS=: read -r label addr port target; do
  # The stopgap of 2026-11-24 put these three labels in /Library/LaunchDaemons: unload by
  # LABEL, wherever it was loaded from, and remove that copy.
  launchctl bootout "system/$label" 2>/dev/null && sleep 1 || true
  rm -f "/Library/LaunchDaemons/$label.plist"
  cat > "$EDGE_RELAY_DIR/$label.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>UserName</key><string>nobody</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/nc</string><string>127.0.0.1</string><string>$target</string></array>
  <key>inetdCompatibility</key><dict><key>Wait</key><false/></dict>
  <key>Sockets</key>
  <dict>
    <key>v4</key><dict><key>SockNodeName</key><string>$addr</string><key>SockServiceName</key><string>$port</string></dict>
  </dict>
</dict>
</plist>
PL
  chown root:wheel "$EDGE_RELAY_DIR/$label.plist"; chmod 644 "$EDGE_RELAY_DIR/$label.plist"
done

# The boot job's script: the aliases first, then each relay. Written out rather than inlined in
# the plist so that it can be read, and run by hand, as it is two lines below.
cat > "$EDGE_RELAY_DIR/edge-boot.sh" <<BOOT
#!/bin/sh
# Written by infra/host/host-setup.sh (make host-setup); removed by make host-undo.
for ip in $EDGE_IP $PUBLIC_EDGE_IP; do
  /sbin/ifconfig lo0 | /usr/bin/grep -q "inet \$ip " || /sbin/ifconfig lo0 alias "\$ip" up
done
for label in $(edge_relays | cut -d: -f1 | tr '\n' ' '); do
  /bin/launchctl bootout "system/\$label" 2>/dev/null && /bin/sleep 1
  /bin/launchctl bootstrap system "$EDGE_RELAY_DIR/\$label.plist"
done
BOOT
chown root:wheel "$EDGE_RELAY_DIR/edge-boot.sh"; chmod 755 "$EDGE_RELAY_DIR/edge-boot.sh"

BOOT_PLIST="/Library/LaunchDaemons/$EDGE_BOOT_LABEL.plist"
cat > "$BOOT_PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$EDGE_BOOT_LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>$EDGE_RELAY_DIR/edge-boot.sh</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
PL
chown root:wheel "$BOOT_PLIST"; chmod 644 "$BOOT_PLIST"
launchctl bootout "system/$EDGE_BOOT_LABEL" 2>/dev/null && sleep 1 || true
# RunAtLoad: bootstrapping it runs edge-boot.sh once, now — which is what loads the relays.
launchctl bootstrap system "$BOOT_PLIST"
sleep 2
edge_relays | while IFS=: read -r label addr port target; do
  if nc -z -w 2 "$addr" "$port" 2>/dev/null; then
    echo "4/4  $label: $addr:$port -> 127.0.0.1:$target"
  else
    echo "4/4  $label is NOT listening on $addr:$port"; exit 1
  fi
done

echo
echo "Done. Verify with: make doctor"
