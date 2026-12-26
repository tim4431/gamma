// A local server opened to the local network (docs/dev/desktop.md "Open to
// the local network"): the addresses other devices reach this computer at,
// the port a person may give such a server, and what the launcher asks
// before one is opened. lib/sidecar.js starts it, backend/gamma/lan_access.py
// refuses whoever is not on the network.

const os = require('os');
const hostScope = require('./hostScope');

// Adapters that lead to a virtual machine or a container, never to a phone.
// A Hyper-V switch bridged to the network card holds the computer's own
// address there, so only Hyper-V's inner ones are named.
const VIRTUAL = /^(docker|br-|veth(?!ernet)|virbr|vmnet|vboxnet|vnic|bridge1\d\d$|lxc|podman|cni)|^vEthernet \((WSL|Default Switch|DockerNAT|nat)|VirtualBox|VMware/i;
const VPN = /^(utun|tun|tap|wg|ppp|tailscale)/i;

// The ports browsers refuse (the Fetch standard's list, from 1024 up), the
// shell's own health check with them.
const REFUSED_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

// This computer's IPv4 addresses on its local networks, those of a VPN such
// as Tailscale last. A self-assigned address (169.254) means no network.
function addresses(interfaces = os.networkInterfaces()) {
  const found = [];
  const last = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (VIRTUAL.test(name)) continue;
    for (const a of addrs || []) {
      if (a.internal || !(a.family === 'IPv4' || a.family === 4)) continue;
      if (a.address.startsWith('169.254.') || hostScope.literal(a.address) !== hostScope.LAN) continue;
      const list = VPN.test(name) || a.address.startsWith('100.') ? last : found;
      if (!list.includes(a.address)) list.push(a.address);
    }
  }
  return [...found, ...last];
}

// The port typed for a server: a number, 0 for none typed (the server keeps
// the one it has, or gets one at its first start). Throws with words.
// `taken`: the ports of the other local servers.
function parsePort(text, taken = []) {
  const t = String(text ?? '').trim();
  if (!t) return 0;
  const port = /^\d+$/.test(t) ? Number(t) : NaN;
  if (!(port >= 1024 && port <= 65535)) throw new Error('The port is a number from 1024 to 65535.');
  if (REFUSED_PORTS.has(port)) throw new Error(`Browsers do not open port ${port}. Choose another one.`);
  if (taken.includes(port)) throw new Error(`Another local server has port ${port}.`);
  return port;
}

// The native question before a server is opened: Cancel is its default.
function question(name) {
  return {
    message: `Let other devices on this network open ${name}?`,
    detail: 'For your safety, a local server normally answers this computer only.\n\n'
      + '• Whoever signs in as its admin also reaches its synced folders, and can run programs on this computer through its AI agents and extensions.\n'
      + '• What is sent, the password included, is not encrypted: others on the network could read it.\n\n'
      + 'Do this only on a network you trust, such as your home’s, and turn it off before you use a public one. The server starts again now, which stops what it is doing.',
    buttons: ['Open to this network', 'Cancel'],
  };
}

module.exports = { addresses, parsePort, question };
