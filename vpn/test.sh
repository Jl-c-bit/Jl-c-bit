#!/usr/bin/env bash
# End-to-end test. Builds a fake internet out of Linux namespaces (3 servers,
# 2 devices, 1 website) and runs the real vpn.sh against it, with ssh and
# systemctl replaced by small stand-ins. Needs root, iproute2, wireguard-tools,
# iptables, curl and python3; uses wireguard-go if the kernel has no WireGuard.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
T=$(mktemp -d) PIDS=()
V6=yes; [ -e /proc/net/if_inet6 ] || { V6=no; echo "SKIP this kernel has no IPv6: the IPv6 leak checks will not run"; }
# shellcheck disable=SC2317 # called by the trap
cleanup() {
  local p q
  iptables -D FORWARD -i vpntest0 -j ACCEPT 2>/dev/null || true
  ip6tables -D FORWARD -i vpntest0 -j ACCEPT 2>/dev/null || true
  for p in "${PIDS[@]}"; do
    # Everything started inside that fake machine, including wireguard-go.
    for q in $(ip netns pids "vt$p" 2>/dev/null); do kill -9 "$q" 2>/dev/null || true; done
    ip netns del "vt$p" 2>/dev/null || true
  done
  ip link del vpntest0 2>/dev/null || true
  rm -rf "${T:?}"
}
trap cleanup EXIT
mkdir -p "$T/bin" /etc/wireguard
export VPN_CONF=$T/servers.conf VPN_STATE=$T/state T

cat > "$T/bin/ssh" <<'S'
#!/usr/bin/env bash
while [ "$1" = -o ]; do shift 2; done
[ ! -e "$T/offline-$1" ] || { echo "ssh: $1 unreachable" >&2; exit 255; }
exec nsenter -t "$(cat "$T/pid-$1")" -n -m bash -c "$2"
S
cat > "$T/bin/systemctl" <<'S'
#!/usr/bin/env bash
up() { wg show wg0 >/dev/null 2>&1; }
case "$*" in
  "is-active -q wg-quick@wg0") up ;;
  "start wg-quick@wg0") echo start >> /run/starts; wg-quick up wg0 >/run/log 2>&1 || { cat /run/log >&2; exit 1; } ;;
  "stop wg-quick@wg0"|"disable -q --now wg-quick@wg0") ! up || wg-quick down wg0 >/run/log 2>&1 ;;
  "enable -q wg-quick@wg0") ;;
  *) echo "unexpected: systemctl $*" >&2; exit 1 ;;
esac
S
chmod +x "$T/bin/"*
export PATH=$T/bin:$PATH

on() { local m=$1; shift; nsenter -t "$(cat "$T/pid-$m")" -n -m "$@"; }
# shellcheck disable=SC2016 # expanded inside the machine
machine() { # name, last octet: a machine with its own network, /run and configs
  unshare --net --mount bash -c '
    mount -t tmpfs t /run; mount -t tmpfs t /etc/wireguard; mount -t tmpfs t /etc/sysctl.d
    touch "$T/ready-$0"; exec sleep infinity' "$1" &
  local p=$!
  disown "$p" # no "Killed" message at cleanup
  echo "$p" > "$T/pid-$1"
  until [ -e "$T/ready-$1" ]; do sleep 0.1; done
  ip netns attach "vt$p" "$p"
  PIDS+=("$p")
  ip link add "vt$2" type veth peer name eth0 netns "vt$p"
  ip link set "vt$2" master vpntest0 up
  on "$1" ip link set lo up
  on "$1" ip link set eth0 up
  on "$1" ip addr add "203.0.113.$2/24" dev eth0
  [ $V6 = no ] || on "$1" ip -6 addr add "2001:db8::$2/64" dev eth0 nodad
  [ "$1" != web ] || return 0 # "web" is the router
  on "$1" ip route add default via 203.0.113.80
  [ $V6 = no ] || on "$1" ip -6 route add default via 2001:db8::80
}
connect() { # device, config
  grep -v '^DNS' "$2" > "$T/wg0.conf" # no resolver to configure in here
  [ $V6 = yes ] || sed -i 's/, fd77.*//; s/, ::.0//' "$T/wg0.conf"
  on "$1" cp "$T/wg0.conf" /etc/wireguard/wg0.conf
  on "$1" wg-quick up wg0 >"$T/log" 2>&1 || { cat "$T/log"; exit 1; }
}
disconnect() { on "$1" wg-quick down wg0 >/dev/null 2>&1; }
seen_as() { on "$1" curl -s --noproxy '*' -m 8 http://198.51.100.80/ || echo none; }
seen_as6() { on "$1" curl -s --noproxy '*' -m 3 'http://[2001:db8:1::80]/' || echo none; }
pings() { if on "$1" ping -c1 -W3 "$2" >/dev/null 2>&1; then echo yes; else echo no; fi; }
fails=0
expect() { # description, wanted, got
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: wanted '$2', got '$3'"; fails=1; fi
}

ip link add vpntest0 type bridge
ip link set vpntest0 up
# If this machine filters bridged packets (Docker does), let the test's through.
iptables -I FORWARD -i vpntest0 -j ACCEPT 2>/dev/null || true
ip6tables -I FORWARD -i vpntest0 -j ACCEPT 2>/dev/null || true
for i in 1 2 3; do machine "s$i" "$i"; done
machine laptop 50; machine phone 51; machine web 80
# The website must not be on the devices' own network: WireGuard leaves local
# traffic alone. So "web" is everyone's router, with the site on a far address.
on web ip addr add 198.51.100.80/32 dev lo
[ $V6 = no ] || on web ip -6 addr add 2001:db8:1::80/128 dev lo nodad
on web python3 -c '
import http.server, socket, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers()
        self.wfile.write(self.client_address[0].replace("::ffff:", "").encode())
    def log_message(self, *a): pass
class S(http.server.ThreadingHTTPServer):
    address_family = socket.AF_INET6 if sys.argv[1] == "yes" else socket.AF_INET
S(("", 80), H).serve_forever()' $V6 &
disown
for i in 1 2 3; do echo "srv$i 203.0.113.$i s$i"; done > "$VPN_CONF"
sleep 1

expect "without VPN the website sees the laptop" 203.0.113.50 "$(seen_as laptop)"
[ $V6 = no ] || expect "without VPN IPv6 works" 2001:db8::50 "$(seen_as6 laptop)"

"$HERE/vpn.sh" up
"$HERE/vpn.sh" add laptop
"$HERE/vpn.sh" add phone
D=$VPN_STATE/devices

for i in 1 2 3; do
  connect laptop "$D/laptop/srv$i.conf"
  expect "through srv$i the website sees srv$i" "203.0.113.$i" "$(seen_as laptop)"
  [ "$i$V6" != 1yes ] || expect "IPv6 does not leak around the VPN" none "$(seen_as6 laptop)"
  disconnect laptop
done
for a in 1 2 3; do for b in 1 2 3; do
  [ $a = $b ] || expect "srv$a reaches srv$b privately" yes "$(pings s$a 10.77.$b.1)"
done; done

connect laptop "$D/laptop/srv1.conf"
connect phone "$D/phone/srv3.conf"
seen_as phone >/dev/null # first packet registers the phone with srv3
expect "laptop on srv1 reaches phone on srv3" yes "$(pings laptop 10.77.3.3)"
on web ip route add 10.77.0.0/16 via 203.0.113.1
expect "outsiders cannot open connections to devices" no "$(pings web 10.77.1.2)"
on s1 ip addr add 169.254.10.1/24 dev eth0
on web ip addr add 169.254.10.2/24 dev eth0
expect "the server can reach link-local metadata" yes "$(pings s1 169.254.10.2)"
expect "devices cannot reach link-local metadata" no "$(pings laptop 169.254.10.2)"

touch "$T/offline-s2"
rc=0; "$HERE/vpn.sh" remove phone > "$T/out" 2>&1 || rc=1
expect "a revoke that misses a server reports failure" 1 "$rc"
rm "$T/offline-s2"
"$HERE/vpn.sh" up
expect "revoked phone is cut off" none "$(seen_as phone)"
for i in 1 2 3; do expect "srv$i has only its 3 remaining peers" 3 "$(on s$i wg show wg0 peers | wc -l)"; done
expect "laptop stayed connected" 203.0.113.1 "$(seen_as laptop)"
expect "changing devices never restarted srv1" 1 "$(on s1 cat /run/starts | wc -l)"

"$HERE/vpn.sh" status >/dev/null
echo port=443 >> "$VPN_CONF"
expect "ports below 1024 are refused up front" 1 "$("$HERE/vpn.sh" up 2>&1 | grep -c 'must be 1024-65535')"
sed -i s/port=443/port=2443/ "$VPN_CONF"
"$HERE/vpn.sh" up
expect "changing the port leaves no stale firewall rules" 1 "$(on s1 iptables -S INPUT | grep -c dport)"
disconnect laptop; connect laptop "$D/laptop/srv2.conf"
expect "works on the new port" 203.0.113.2 "$(seen_as laptop)"
"$HERE/vpn.sh" down
expect "down removes every firewall rule" 0 "$(on s1 iptables-save | grep -c '^-A' || true)"
expect "key files are private" "" "$(find "$VPN_STATE" -type f -perm /077)"
[ "$fails" = 0 ] && echo "ALL PASSED"
exit "$fails"
