#!/usr/bin/env bash
# Three-server WireGuard VPN: generates every key and config here, and pushes
# them to the servers over SSH. Works with the bash 3.2 that macOS ships.
set -euo pipefail
umask 077

HERE=$(cd "$(dirname "$0")" && pwd)
CONF=${VPN_CONF:-$HERE/servers.conf}
STATE=${VPN_STATE:-$HERE/state}
PORT=51820
DNS=1.1.1.1,1.0.0.1
NET=10.77            # server N owns 10.77.N.0/24
NET6=fd77:77:77      # devices only; see client_conf

usage() {
  cat <<'U'
Usage: ./vpn.sh <command>
  up                   install or update the VPN on all three servers
  add <device>         create a device and give it access to all three servers
  remove <device>      revoke a device
  list                 list devices
  qr <device> <server> show a QR code for the WireGuard phone app
  status               show each server's live connections
  down                 stop the VPN on all three servers (keeps your keys)
U
}
die() { echo "error: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || die "'$1' is not installed ($2)"; }

NAMES=() HOSTS=() LOGINS=()
load_servers() {
  [ -f "$CONF" ] || die "no $CONF: copy servers.conf.example to servers.conf and fill it in"
  local name host login extra i
  while read -r name host login extra || [ -n "$name" ]; do
    case $name in
      ''|'#'*) continue ;;
      port=*) PORT=${name#port=}; 
        # Ubuntu 26.04's AppArmor profile stops wg-quick from using ports below 1024.
        { [[ $PORT =~ ^[1-9][0-9]{3,4}$ ]] && [ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ]; } || die "servers.conf: port must be 1024-65535"
        continue ;;
      dns=*) DNS=${name#dns=}; [[ $DNS =~ ^[0-9a-fA-F.:,]+$ ]] || die "servers.conf: bad dns"; continue ;;
    esac
    { [ -n "$login" ] && [ -z "$extra" ]; } || die "servers.conf: '$name' needs exactly: name, address, SSH login"
    [[ $name =~ ^[a-z0-9]{1,8}$ ]] || die "server name '$name': use 1-8 lowercase letters or digits"
    [[ $host =~ ^[A-Za-z0-9.-]+$ ]] || die "server '$name': bad address '$host'"
    [[ $login != -* ]] || die "server '$name': bad SSH login '$login'"
    for ((i = 0; i < ${#NAMES[@]}; i++)); do
      [ "${NAMES[i]}" != "$name" ] || die "server name '$name' is used twice"
      [ "${HOSTS[i]}" != "$host" ] || die "address '$host' is used twice"
    done
    NAMES+=("$name") HOSTS+=("$host") LOGINS+=("$login")
  done < "$CONF"
  [ ${#NAMES[@]} -eq 3 ] || die "servers.conf must list exactly 3 servers (found ${#NAMES[@]})"
}

check_device() {
  [[ ${1:-} =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]] || die "device name: lowercase letters, digits and dashes"
}

# Create a secret once, then keep it. $1 = file, $2 = genkey or genpsk
secret() {
  [ -s "$1" ] || { mkdir -p "$(dirname "$1")"; wg "$2" > "$1.tmp"; mv "$1.tmp" "$1"; }
}

# Servers are keyed by position in servers.conf, so renaming one keeps its keys.
make_server_keys() {
  local i j
  for i in 1 2 3; do
    secret "$STATE/servers/$i.key" genkey
    for ((j = i + 1; j <= 3; j++)); do secret "$STATE/servers/$i-$j.psk" genpsk; done
  done
}

server_conf() { # $1 = server number
  local n=$1 j lo hi dir num
  cat <<C
[Interface]
Address = $NET.$n.1/16
ListenPort = $PORT
PrivateKey = $(cat "$STATE/servers/$n.key")
# Each rule is inserted above the previous one, so read them bottom to top:
# devices may reach the internet and each other, but not the cloud provider's
# link-local metadata service; nothing outside may open a connection to a device.
PostUp = iptables -I INPUT -p udp --dport $PORT -j ACCEPT
PostUp = iptables -I FORWARD -o %i -j DROP
PostUp = iptables -I FORWARD -o %i -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
PostUp = iptables -I FORWARD -i %i -j ACCEPT
PostUp = iptables -I FORWARD -i %i -d 169.254.0.0/16 -j DROP
PostUp = iptables -t nat -A POSTROUTING -s $NET.0.0/16 ! -o %i -j MASQUERADE
PostDown = iptables -D INPUT -p udp --dport $PORT -j ACCEPT
PostDown = iptables -D FORWARD -o %i -j DROP
PostDown = iptables -D FORWARD -o %i -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
PostDown = iptables -D FORWARD -i %i -j ACCEPT
PostDown = iptables -D FORWARD -i %i -d 169.254.0.0/16 -j DROP
PostDown = iptables -t nat -D POSTROUTING -s $NET.0.0/16 ! -o %i -j MASQUERADE
C
  for j in 1 2 3; do
    [ "$j" != "$n" ] || continue
    if [ "$n" -lt "$j" ]; then lo=$n hi=$j; else lo=$j hi=$n; fi
    cat <<C

# server ${NAMES[j-1]}
[Peer]
PublicKey = $(wg pubkey < "$STATE/servers/$j.key")
PresharedKey = $(cat "$STATE/servers/$lo-$hi.psk")
Endpoint = ${HOSTS[j-1]}:$PORT
AllowedIPs = $NET.$j.0/24
PersistentKeepalive = 25
C
  done
  for dir in "$STATE"/devices/*/; do
    [ -f "$dir/num" ] || continue
    num=$(cat "$dir/num")
    cat <<C

# device $(basename "$dir")
[Peer]
PublicKey = $(wg pubkey < "$dir/$n.key")
PresharedKey = $(cat "$dir/$n.psk")
AllowedIPs = $NET.$n.$num/32
C
  done
}

# The servers carry IPv4 only. The device still sends IPv6 into the tunnel,
# where it is dropped, so it cannot leak around the VPN.
client_conf() { # $1 = device, $2 = server number
  local dir=$STATE/devices/$1 num
  num=$(cat "$dir/num")
  cat <<C
[Interface]
Address = $NET.$2.$num/32, $NET6:$2::$num/128
PrivateKey = $(cat "$dir/$2.key")
DNS = $DNS

[Peer]
PublicKey = $(wg pubkey < "$STATE/servers/$2.key")
PresharedKey = $(cat "$dir/$2.psk")
Endpoint = ${HOSTS[$2-1]}:$PORT
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 25
C
}

# Rebuilt on every push, so a changed server address reaches the device files.
write_client_confs() {
  local dir i
  for dir in "$STATE"/devices/*/; do
    [ -f "$dir/num" ] || continue
    rm -f "${dir:?}"/*.conf
    for i in 1 2 3; do client_conf "$(basename "$dir")" "$i" > "$dir/${NAMES[i-1]}.conf"; done
  done
}

# Run the script on stdin as root on a server. Secrets travel on stdin, never
# in a command line that other users on the server could read.
remote() { # $1 = server index from 0
  # shellcheck disable=SC2016 # expanded on the server
  ssh -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new "${LOGINS[$1]}" \
    'if [ "$(id -u)" = 0 ]; then exec bash -s; else exec sudo -n bash -s; fi'
}

install_script() { # $1 = server number
  cat <<'S'
main() {
set -euo pipefail
umask 077
if ! command -v wg-quick >/dev/null || ! command -v iptables >/dev/null; then
  command -v apt-get >/dev/null || { echo "only Debian and Ubuntu servers are supported" >&2; exit 1; }
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null </dev/null
  apt-get install -y -qq wireguard-tools iptables >/dev/null </dev/null
fi
new=/etc/wireguard/wg0.conf.new cur=/etc/wireguard/wg0.conf
mkdir -p /etc/wireguard
if [ -f "$cur" ] && ! grep -q '^# Managed by vpn.sh' "$cur"; then
  echo "refusing to overwrite $cur: it was not made by this tool" >&2; exit 1
fi
(umask 022; echo 'net.ipv4.ip_forward = 1' > /etc/sysctl.d/99-wg-vpn.conf)
sysctl -q -p /etc/sysctl.d/99-wg-vpn.conf
printf '%s\n' "$CONFIG" > "$new"
iface() { sed '/^\[Peer\]/,$d; /^#/d; /^$/d' "$1"; }
if systemctl is-active -q wg-quick@wg0 && [ "$(iface "$new")" = "$(iface "$cur")" ]; then
  # Only the peers changed: swap them without dropping live connections.
  mv "$new" "$cur"
  wg-quick strip wg0 > /etc/wireguard/wg0.sync
  wg syncconf wg0 /etc/wireguard/wg0.sync
  rm -f /etc/wireguard/wg0.sync
else
  # Stop with the old file in place, so its own firewall rules are removed.
  systemctl stop wg-quick@wg0
  mv "$new" "$cur"
  systemctl start wg-quick@wg0
fi
systemctl enable -q wg-quick@wg0
}
S
  printf 'CONFIG=%q\nmain\n' "# Managed by vpn.sh: edits here are overwritten
$(server_conf "$1")"
}

push() {
  local i failed=''
  make_server_keys
  write_client_confs
  for i in 0 1 2; do
    printf '%-8s ' "${NAMES[i]}"
    if install_script $((i + 1)) | remote "$i"; then echo ok; else echo FAILED; failed+=" ${NAMES[i]}"; fi
  done
  [ -z "$failed" ] || die "not updated:$failed. Fix that, then run './vpn.sh up' to retry"
}

cmd_add() {
  check_device "${1:-}"
  local dir=$STATE/devices/$1 n=2 i
  [ ! -f "$dir/num" ] || die "device '$1' already exists"
  while cat "$STATE"/devices/*/num 2>/dev/null | grep -x "$n" >/dev/null; do n=$((n + 1)); done
  [ "$n" -le 254 ] || die "no free addresses (253 devices is the limit)"
  for i in 1 2 3; do secret "$dir/$i.key" genkey; secret "$dir/$i.psk" genpsk; done
  echo "$n" > "$dir/num"
  push
  echo "Configs for '$1' (each one is a secret; import them into the WireGuard app):"
  for i in 0 1 2; do echo "  $dir/${NAMES[i]}.conf"; done
}

cmd_remove() {
  check_device "${1:-}"
  [ -d "$STATE/devices/$1" ] || die "no device '$1'"
  rm -rf "${STATE:?}/devices/${1:?}"
  push
  echo "Revoked '$1' on all three servers."
}

cmd_list() {
  local dir
  for dir in "$STATE"/devices/*/; do
    [ ! -f "$dir/num" ] || basename "$dir"
  done
}

cmd_qr() {
  check_device "${1:-}"
  need qrencode "brew or apt install qrencode"
  [[ ${2:-} =~ ^[a-z0-9]+$ ]] || die "usage: ./vpn.sh qr <device> <server>"
  [ -f "$STATE/devices/$1/$2.conf" ] || die "no config for device '$1' on server '$2'"
  qrencode -t ansiutf8 < "$STATE/devices/$1/$2.conf"
}

each_server() { # $1 = script to run as root everywhere
  local i rc=0
  for i in 0 1 2; do
    echo "== ${NAMES[i]}"
    remote "$i" <<< "$1" || { echo "FAILED" >&2; rc=1; }
  done
  return $rc
}

cmd=${1:-}
[ $# -eq 0 ] || shift
case $cmd in
  up|add|remove|list|qr|status|down) ;;
  ''|help|-h|--help) usage; exit 0 ;;
  *) usage >&2; exit 1 ;;
esac
need wg "brew or apt install wireguard-tools"
load_servers
case $cmd in
  up) push ;;
  status) each_server 'wg show wg0' ;;
  down) each_server 'systemctl disable -q --now wg-quick@wg0 && echo stopped' ;;
  *) "cmd_$cmd" "$@" ;;
esac
