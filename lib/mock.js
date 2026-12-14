// Testmodus (MOCK=1): verzonnen leveringen, er gaat niets naar Exact of nShift.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const deliveries = [
  {
    id: 'mock-1', deliveryNumber: 90001, salesOrderNumber: 80001, customerCode: '1001',
    customerName: 'Voorbeeld Interieurbouw B.V.', contact: 'Inkoop', pickedBy: 'Testpicker',
    remarks: 'Levering vóór 12:00. Bel bij afwijkende levertijd.', shippingMethodCode: '',
    receiver: { name: 'Voorbeeld Interieurbouw B.V.', street: 'Voorbeeldweg', houseNo: '12', zipCode: '3542 AD', city: 'Utrecht', country: 'NL', contact: 'Inkoop', phone: '', email: '' },
    lines: [
      { itemCode: 'LD-60-450', description: 'Ladegeleider 450 mm, set', ordered: 4, delivered: 4, unit: 'set', location: 'A-03-2' },
      { itemCode: 'SCH-M8-25', description: 'Bevestigingsset M8 x 25', ordered: 2, delivered: 2, unit: 'st', location: 'B-11-1' },
      { itemCode: 'LA-MAAT-0193', description: 'Lade op maat', ordered: 1, delivered: 1, unit: 'st', location: 'M-01' },
    ],
  },
  {
    id: 'mock-2', deliveryNumber: 90002, salesOrderNumber: 80002, customerCode: '9294',
    customerName: 'Testklant Webshop', contact: 'T. Tester', pickedBy: 'Testpicker', remarks: '', shippingMethodCode: '',
    receiver: { name: 'Testklant Webshop', street: 'Teststraat', houseNo: '4', zipCode: '8011 AB', city: 'Zwolle', country: 'NL', contact: 'T. Tester', phone: '', email: '' },
    lines: [{ itemCode: 'GR-128-RVS', description: 'Greep 128 mm rvs-look', ordered: 10, delivered: 10, unit: 'st', location: 'C-02-4' }],
  },
  {
    id: 'mock-3', deliveryNumber: 90003, salesOrderNumber: 80003, customerCode: '1003',
    customerName: 'Exemple Meubles BV', contact: '', pickedBy: 'Testpicker', remarks: '', shippingMethodCode: '',
    receiver: { name: 'Exemple Meubles BV', street: 'Voorbeeldlaan', houseNo: '8', zipCode: '2000', city: 'Antwerpen', country: 'BE', contact: '', phone: '', email: '' },
    lines: [{ itemCode: 'SCH-35-CLIP', description: 'Scharnier 35 mm clip-on', ordered: 50, delivered: 50, unit: 'st', location: 'D-07-1' }],
  },
  {
    // Deze levering laat het foutscherm zien: de postcode klopt niet.
    id: 'mock-4', deliveryNumber: 90004, salesOrderNumber: 80004, customerCode: '1004',
    customerName: 'Foutadres Demo', contact: '', pickedBy: 'Testpicker', remarks: '', shippingMethodCode: 'GEHAALD',
    receiver: { name: 'Foutadres Demo', street: 'Havenstraat', houseNo: '4', zipCode: '9999 ZZ', city: 'Zwolle', country: 'NL', contact: '', phone: '', email: '' },
    lines: [{ itemCode: 'LD-60-500', description: 'Ladegeleider 500 mm, set', ordered: 2, delivered: 2, unit: 'set', location: 'A-03-3' }],
  },
  {
    // Zelfde klant en adres als 90001: hiermee probeer je bundelen en bijvoegen.
    id: 'mock-5', deliveryNumber: 90005, salesOrderNumber: 80005, customerCode: '1001',
    customerName: 'Voorbeeld Interieurbouw B.V.', contact: 'Inkoop', pickedBy: 'Testpicker', remarks: '', shippingMethodCode: '', description: 'Nabestelling keuken Jansen',
    receiver: { name: 'Voorbeeld Interieurbouw B.V.', street: 'Voorbeeldweg', houseNo: '12', zipCode: '3542 AD', city: 'Utrecht', country: 'NL', contact: 'Inkoop', phone: '', email: '' },
    lines: [{ itemCode: 'GR-160-ZW', description: 'Greep 160 mm mat zwart', ordered: 6, delivered: 4, unit: 'st', location: 'C-02-6' }],
  },
  {
    // Zo boekt kantoor een order zonder vast afleveradres: "Leveren aan" is de verzameldebiteur
    // "Adres in opmerking" (postcode 0000AA) en het adres staat in de opmerking van de order.
    id: 'mock-6', deliveryNumber: 90006, salesOrderNumber: 80006, customerCode: '9946',
    customerName: 'Adres in opmerking', contact: '', pickedBy: 'Testpicker', shippingMethodCode: '',
    orderedBy: 'Voorbeeld Kantoorinrichting B.V.', orderedByContact: '', yourRef: 'Elektro Voorbeeld',
    remarks: '', orderRemarks: 'Elektro Voorbeeld\nt.a.v. de nieuwe werkplekken\nKerklaan 14\n3828 EA   Hoogland',
    receiver: { name: 'Adres in opmerking', street: '', houseNo: '', zipCode: '0000AA', city: '', country: 'NL', contact: '', phone: '', email: '' },
    lines: [{ itemCode: 'LD-60-400', description: 'Ladegeleider 400 mm, set', ordered: 3, delivered: 3, unit: 'set', location: 'A-03-1' }],
  },
  {
    // Zelfde verzameldebiteur, maar in de opmerking staat geen adres: de inpakker moet het invullen.
    id: 'mock-7', deliveryNumber: 90007, salesOrderNumber: 80007, customerCode: '9946',
    customerName: 'Adres in opmerking', contact: '', pickedBy: 'Testpicker', shippingMethodCode: '',
    orderedBy: 'Timmerbedrijf Voorbeeld', orderedByContact: 'J. Timmer',
    remarks: '', orderRemarks: 'Adres volgt, klant belt nog.',
    receiver: { name: 'Adres in opmerking', street: '', houseNo: '', zipCode: '0000AA', city: '', country: 'NL', contact: '', phone: '', email: '' },
    lines: [{ itemCode: 'GR-128-RVS', description: 'Greep 128 mm rvs-look', ordered: 4, delivered: 4, unit: 'st', location: 'C-02-4' }],
  },
];

const shipped = new Map();
const base = (d) => ({ handover: require('./config').handover(d.shippingMethodCode), backorder: d.deliveryNumber === 90005 ? [{ line: 2, itemCode: 'SCH-M6-16', description: 'Bevestigingsset M6 x 16', ordered: 4, remaining: 4, unit: 'st', expected: new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10), salesOrderNumber: 80005 }] : [], orderedBy: d.customerName, orderedByContact: d.contact, yourRef: d.deliveryNumber === 90001 ? 'PO-2026-0412' : '', ...d, deliveryDate: new Date().toISOString(), created: new Date().toISOString(), trackingNumber: shipped.get(d.id) || '' });

module.exports = {
  exact: {
    isConnected: () => true,
    async openDeliveries() {
      // Zelfde vorm als het echte overzicht: nieuwste eerst, twee van vandaag en twee van eerder.
      const ago = [4 * 60000, 26 * 60000, 26 * 3600000, 3 * 86400000, 9 * 60000, 14 * 60000, 19 * 60000];
      return deliveries
        .map(base)
        .filter((d) => !d.trackingNumber)
        .map((d) => ({
          deliveryNumber: d.deliveryNumber,
          salesOrderNumbers: [d.salesOrderNumber],
          customerCode: d.customerCode,
          customerName: d.customerName,
          description: d.description || (d.remarks ? 'Spoed' : ''),
          // Exact geeft de plaatselijke tijd terug alsof het UTC is; de testmodus doet dat na.
          created: new Date(Date.now() - ago[d.deliveryNumber - 90001] + 3600000).toISOString(),
          pickedBy: d.pickedBy,
          lineCount: d.lines.length,
          units: d.lines.reduce((s, l) => s + l.delivered, 0),
          partial: d.lines.some((l) => l.delivered < l.ordered),
          shippingMethod: '',
          handover: require('./config').handover(d.shippingMethodCode),
        }));
    },
    async findDeliveries(number, { orderOnly = false, deliveryOnly = false } = {}) {
      const n = Number(String(number).replace(/\D/g, ''));
      return deliveries.filter((d) => (!orderOnly && d.deliveryNumber === n) || (!deliveryOnly && d.salesOrderNumber === n)).map(base);
    },
    async pickupOrders() {
      return [{ orderNumber: 80011, customerName: 'Timmerbedrijf Van Dam', orderDate: new Date().toISOString(), partlyDelivered: false, handover: 'Afhalen' }, { orderNumber: 80012, customerName: 'Voorbeeld Interieurbouw B.V.', orderDate: new Date().toISOString(), partlyDelivered: true, handover: 'Bezorgen' }];
    },
    // 80009: een order die wel bestaat maar nog geen levering heeft.
    async openOrder(number) {
      const n = Number(String(number).replace(/\D/g, ''));
      if (n !== 80009) return null;
      return { orderNumber: 80009, customerName: 'Garage De Linde', cancelled: false, lines: [
        { line: 1, itemCode: 'KAB-2X075', description: 'Kabel 2 x 0,75 mm, rol 100 m', ordered: 2, remaining: 2, unit: 'st', salesOrderNumber: 80009 },
        { line: 2, itemCode: 'SCH-M6-16', description: 'Bevestigingsset M6 x 16', ordered: 10, remaining: 10, unit: 'st', salesOrderNumber: 80009 },
      ] };
    },
    async deliveryDetail(d) {
      return base(deliveries.find((x) => x.id === d.id));
    },
    // Voorbeeldadressen op .example: die bestaan niet, er kan dus nooit iets aankomen.
    async mailAddress(d) {
      if (d.deliveryNumber === 90004) return { email: '', name: '', source: '' };
      return { email: `inkoop@klant-${d.customerCode}.example`, name: d.contact || '', source: 'contactpersoon' };
    },
    async writeTracking(id, tracking) {
      await wait(200);
      shipped.set(id, tracking);
    },
  },
  nshift: {
    async book(station, shipment) {
      await wait(700);
      const recv = shipment.addresses.find((a) => a.type === 'RECV');
      if (recv.zipCode.replace(/\s/g, '').toUpperCase() === '9999ZZ') {
        const err = new Error('De postcode past niet bij de plaats. Pas het adres aan en boek opnieuw.');
        err.name = 'NshiftError';
        throw err;
      }
      // Proef voor een geweigerde verpakking: met postcode 9997 ZZ geeft nShift de fout die Parts Express
      // gaf op 14 december (geen regel voor deze verpakking of combinatie).
      if (recv.zipCode.replace(/\s/g, '').toUpperCase() === '9997ZZ') {
        const err = new Error("Booking failed for all shipments Batch boekingsfout. TS222121 Booking failed. [ERROR]: Generic booking error: [TS22: Our business rule lookup didn't find any results. Please contact the helpdesk No rules found with 'Carrier' configured.]");
        err.name = 'NshiftError';
        throw err;
      }
      // Proef voor een half gelukte boeking: met postcode 9998 ZZ mislukt alleen de zending met lengtes.
      if (recv.zipCode.replace(/\s/g, '').toUpperCase() === '9998ZZ' && /L$/.test(shipment.reference)) {
        const err = new Error('Testmodus: de zending met lengtes is geweigerd.');
        err.name = 'NshiftError';
        throw err;
      }
      const prefix = shipment.carrier === 'PEX' ? 'EXP' : '3STEST';
      const numbers = shipment.packages.map((_, i) => `${prefix}${Date.now().toString().slice(-8)}${i + 1}`);
      return { raw: { mock: true }, printed: true, trackingNumbers: numbers, trackingUrl: '', status: 'BOOK' };
    },
    async reprint() {
      await wait(300);
      return { mock: true };
    },
  },
};
