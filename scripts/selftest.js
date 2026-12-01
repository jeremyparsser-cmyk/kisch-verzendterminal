// Snelle controle van de losse onderdelen. Draai met: npm test
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'vt-test-'));
const assert = require('assert');
const { splitStreet, formatZip } = require('../lib/address');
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

assert.strictEqual(formatZip('4561pg', 'NL'), '4561 PG');
assert.strictEqual(formatZip('1041 BC', 'NL'), '1041 BC');
assert.strictEqual(formatZip('3740', 'BE'), '3740');
assert.strictEqual(formatZip('', 'NL'), '');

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
assert.strictEqual(cfg.profiles.find((p) => p.code === 'PNA3').serviceLevelTime, '3096');
assert.strictEqual(cfg.exact.writeback, true, 'terugschrijven staat standaard aan');
assert.strictEqual(cfg.carrierRule.single, cfg.defaultProfile);
assert.strictEqual(cfg.profiles.find((p) => p.code === cfg.carrierRule.single).serviceLevelTime, '3096', 'zakelijk gaat met 3096');
assert.strictEqual(cfg.profiles.find((p) => p.code === cfg.carrierRule.singleConsumer).serviceLevelTime, '3085', 'particulier gaat met 3085');
assert.deepStrictEqual(cfg.carrierRule.consumerCustomers, ['9294']);
// Omzetten van de BizBloqs-export naar Exact
const bb = require('./bizbloqs-naar-exact');
assert.strictEqual(bb.exactCode('A03-05-30-C', 'laatste'), 'A03-05-30C');
assert.strictEqual(bb.exactCode('A03-05-30-C', 'geen'), 'A030530C');
assert.strictEqual(bb.exactCode('ONTVANGST1', 'geen'), 'ONTVANGST1', 'codes die al passen blijven gelijk');
assert.strictEqual(bb.parseQuantity('12').value, 12);
assert.strictEqual(bb.parseQuantity('2,5').value, 2.5);
assert.ok(bb.parseQuantity('1.250').note, 'twijfelgeval wordt gemeld');
const sample = 'Item;Item Description;Location;Serial Number;Quantity;Unit\r\n'
  + 'ABC-1;"Lade; links";A03-05-30-C;;4;S\r\nABC-1;Lade;P01-02-20-B;;6;S\r\nXYZ;Knop;1;;3;S\r\nXYZ;Knop;1;;2;S\r\n';
const conv = bb.convert(bb.parseCsv(sample));
assert.deepStrictEqual(conv.locations.map((l) => l.code), ['1', 'A03-05-30C', 'P01-02-20B']);
assert.strictEqual(conv.stock.find((x) => x.item === 'XYZ').quantity, 5, 'dubbele regels worden opgeteld');
assert.strictEqual(conv.multi.length, 1);
assert.deepStrictEqual(conv.notes.odd, ['1']);
assert.strictEqual(conv.notes.clashes.length, 0);
const telling = bb.countRows(conv.stock, 'Karperweg', 'Test');
assert.deepStrictEqual(telling[0], ['Test', 'Karperweg', '', '', ''], 'eerste regel is alleen de kop van de telling');
assert.ok(telling.some((r) => r[2] === 'ABC-1' && r[3] === 'A03-05-30C' && r[4] === 4));
assert.ok(telling.some((r) => r[2] === 'ABC-1' && r[3] === '1' && r[4] === 0), 'standaardlocatie wordt leeggeteld');
assert.ok(telling.some((r) => r[2] === 'XYZ' && r[3] === '1' && r[4] === 5), 'wat in BizBloqs op locatie 1 ligt blijft daar');
assert.strictEqual(telling.filter((r) => r[2] === 'XYZ').length, 1);
// nShift-accounts: versleuteld bewaren, terminal gaat voor op de omgeving
const accounts = require('../lib/accounts');
const lastig = 'P@$$w0rd#1 "x" ${{y}} é';
assert.strictEqual(accounts.decrypt(accounts.encrypt(lastig)), lastig);
const stationX = { id: '9', name: 'Test', nshiftUser: 'env@x.nl', nshiftPass: 'env' };
assert.strictEqual(accounts.get(stationX).source, 'omgeving');
accounts.save('9', ' a@b.nl ', lastig);
assert.deepStrictEqual(accounts.get(stationX), { user: 'a@b.nl', pass: lastig, source: 'terminal' });
assert.ok(!require('fs').readFileSync(require('path').join(process.env.DATA_DIR, 'nshift-accounts.json'), 'utf8').includes('w0rd'), 'wachtwoord staat niet leesbaar op schijf');
assert.deepStrictEqual(accounts.summary(stationX), { id: '9', name: 'Test', user: 'a@b.nl', configured: true, source: 'terminal' });
accounts.remove('9');
assert.strictEqual(accounts.get({ id: '9', name: 'Test' }), null);
console.log('Alles in orde.');
