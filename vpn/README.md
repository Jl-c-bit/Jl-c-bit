# Three-server VPN

Your own WireGuard VPN across three servers. Each device can go online through
any of them, and the three are linked, so your devices can also reach each other
whichever server each one uses.

Think of it as three front doors to one building: pick any door to go out to the
internet, and the hallways inside connect them all.

## What you need

- **Three Ubuntu or Debian servers** with public IPv4 addresses, ideally freshly
  installed and in three different places. The smallest size is enough. They must
  be real virtual machines (VPS); app hosts like Render and Netlify can't run a VPN.
- **SSH key login** to each, as root or as a user with passwordless `sudo`.
- **UDP port 51820 open** in the provider's firewall, if it has one.
- **On your computer** (Mac, Linux or WSL): `wireguard-tools`, plus `qrencode`
  for phone QR codes. Install both with `brew` or `apt`.

## Set up

```bash
cd vpn
cp servers.conf.example servers.conf   # then fill in your three servers
./vpn.sh up
./vpn.sh add phone
./vpn.sh qr phone one                  # scan it in the WireGuard app
```

`add` makes one config per server, in `state/devices/phone/`. Import all three
into the [WireGuard app](https://www.wireguard.com/install/) and switch between
them there. Turn on only one at a time. Make a separate device for each phone or
computer. To check it works, search "what is my IP" with the VPN on.

## Day to day

| Command | What it does |
|---|---|
| `./vpn.sh add laptop` | Add a device without interrupting the others |
| `./vpn.sh remove phone` | Cut off a lost or old device on all three servers |
| `./vpn.sh list` | List devices |
| `./vpn.sh status` | Show live connections and data used |
| `./vpn.sh up` | Re-apply after editing `servers.conf`, or retry a failed server |
| `./vpn.sh down` | Stop the VPN everywhere; `up` brings it back |

If you change a server's address or the port, run `up` and import the new configs
on your devices. Keep the three servers in the same order in `servers.conf`.

## Good to know

- **`state/` holds every key.** Git ignores it along with `servers.conf`. Never
  share either, and keep a private backup of `state/`: without it you would have
  to set every device up again.
- **Switching is manual.** If a server goes down, pick another in the app.
- **IPv4 only.** IPv6 is blocked while connected so it can't leak around the VPN.
- **DNS** goes through the tunnel to Cloudflare (1.1.1.1). Change it with `dns=`
  in `servers.conf`.
- **Privacy, not anonymity.** Websites see the server's address instead of yours,
  but the hosting company knows who rents it.

## Test

`sudo ./test.sh` simulates the servers, devices and a website on one Linux
machine and runs the real `vpn.sh` against them.
