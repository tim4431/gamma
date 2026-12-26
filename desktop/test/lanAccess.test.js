// lib/lanAccess.js: the addresses other devices are told, and the port a
// person may give a server opened to the local network. `npm test`.

const test = require('node:test');
const assert = require('node:assert/strict');
const { addresses, parsePort } = require('../lib/lanAccess');

const v4 = (address, internal = false) => ({ address, family: 'IPv4', internal });

test('the addresses are this computer\'s on its local networks, a VPN\'s last', () => {
  assert.deepEqual(addresses({
    lo: [v4('127.0.0.1', true)],
    tailscale0: [v4('100.101.102.103')],
    eth0: [v4('192.168.1.20'), { address: 'fe80::1', family: 'IPv6', internal: false }],
    'Wi-Fi': [v4('10.0.0.7'), v4('192.168.1.20')],
    utun4: [v4('10.8.0.2')],
    docker0: [v4('172.17.0.1')],
    'vEthernet (External Switch)': [v4('192.168.7.9')],
    'vEthernet (WSL)': [v4('172.28.64.1')],
    unplugged: [v4('169.254.10.10')],
    public: [v4('203.0.113.9')],
  }), ['192.168.1.20', '10.0.0.7', '192.168.7.9', '100.101.102.103', '10.8.0.2']);
  assert.deepEqual(addresses({ lo: [v4('127.0.0.1', true)] }), [], 'on no network');
});

test('a port is a number from 1024 to 65535 no other local server has; none typed keeps the server\'s own', () => {
  assert.equal(parsePort(' 9001 '), 9001);
  assert.equal(parsePort(''), 0);
  assert.equal(parsePort(undefined), 0);
  for (const bad of ['80', '0', '65536', '9001a', '-9001', '9001.5']) assert.throws(() => parsePort(bad), /from 1024 to 65535/, bad);
  assert.throws(() => parsePort('6000'), /Browsers do not open port 6000/);
  assert.throws(() => parsePort('9001', [9001]), /Another local server has port 9001/);
});
