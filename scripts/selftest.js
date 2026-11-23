// Snelle controle van de losse onderdelen. Draai met: npm test
const assert = require('assert');
const { splitStreet } = require('../lib/address');
const { buildShipment } = require('../lib/nshift');
const cfg = require('../lib/config');

const cases = [
  ['Karperweg 41', 'Karperweg', '41'],
  ['Industrieweg 12 A', 'Industrieweg', '12 A'],
  ['Plein 1945 12-B', 'Plein 1945', '12-B'],
  ['Laan van Nieuw Oost-Indië 133F', 'Laan van Nieuw Oost-Indië', '133F'],
  ['12 Rue de la Paix', 'Rue de la Paix', '12'],
  ['Postbus 123', 'Postbus', '123'],
  ['Dorpsstraat', 'Dorpsstraat', ''],
  ['', '', ''],
];
for (const [input, street, houseNo] of cases) {
  assert.deepStrictEqual(splitStreet(input), { street, houseNo }, `adres: "${input}"`);
}

const s = buildShipment({
  reference: 'GL1',
  profile: cfg.profiles.find((p) => p.code === 'PNA0'),
  receiver: { name: 'Test', street: 'Straat', houseNo: '1', zipCode: '1000 AA', city: 'Amsterdam', country: 'NL' },
  packages: [{ ...cfg.packageTypes[0], weight: 1.2 }, { ...cfg.packageTypes[1], weight: 2.3 }],
});
assert.strictEqual(s.carrier, 'PNA');
assert.strictEqual(s.serviceLevelTime, '3085');
assert.strictEqual(s.numberOfPackages, 2);
assert.strictEqual(s.measurements.weight, 3.5);
assert.deepStrictEqual(s.packages.map((p) => p.lineNo), [1, 2]);
assert.strictEqual(s.addresses.find((a) => a.type === 'RECV').houseNo, '1');
console.log('Alles in orde.');
