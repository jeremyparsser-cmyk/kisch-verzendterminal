// Exact bewaart straat en huisnummer in één veld. nShift wil ze apart.
// "Industrieweg 12 A" -> { street: "Industrieweg", houseNo: "12 A" }
function splitStreet(line) {
  const s = String(line || '').trim().replace(/\s+/g, ' ');
  if (!s) return { street: '', houseNo: '' };

  // Belgisch busnummer: "Offerandestraat 1 Bus 3" -> straat "Offerandestraat", nummer "1 bus 3"
  let m = s.match(/^(.+?)\s+(\d+[a-zA-Z]?)\s*,?\s+(?:bus|bte|boite|boîte)\.?\s*(\w{1,5})$/i);
  if (m && /\D/.test(m[1])) return { street: m[1].trim(), houseNo: `${m[2]} bus ${m[3]}` };

  // Huisnummer achteraan: "Karperweg 41", "Plein 1945 12-B", "Dorpsstraat 10 bis"
  // Het laatste getal telt, zodat "Plein 1945 12-B" goed gaat.
  m = s.match(/^(.+)\s+(\d+(?:\s?[\-\/]?\s?(?:[a-zA-Z]{1,4}|\d+[a-zA-Z]?))?)$/);
  if (m && /\D/.test(m[1])) return { street: m[1].trim(), houseNo: m[2].trim() };

  // Huisnummer vooraan (Belgisch/Frans/Engels): "12 Rue de la Paix"
  m = s.match(/^(\d+[a-zA-Z]?)[,\s]+(.+)$/);
  if (m) return { street: m[2].trim(), houseNo: m[1].trim() };

  return { street: s, houseNo: '' };
}

// Nederlandse postcodes netjes maken: "4561pg" -> "4561 PG". Andere landen blijven zoals ze zijn.
function formatZip(zip, country) {
  const z = String(zip || '').trim();
  const m = /^(\d{4})\s?([a-zA-Z]{2})$/.exec(z);
  if (m && (!country || String(country).trim().toUpperCase() === 'NL')) return `${m[1]} ${m[2].toUpperCase()}`;
  return z;
}

// Kisch zet bij klanten zonder vast afleveradres het adres in de opmerking van de order.
// Dit haalt er een Nederlands adres uit, voor zover dat zonder gokken kan. Het is een voorstel:
// de inpakker bevestigt het op het scherm. Geen of meer dan één postcode: dan geen voorstel.
//   "Afleveradres: Jan de Vries, Dorpsstraat 12a, 1234 AB Utrecht"
//   -> { name: 'Jan de Vries', street: 'Dorpsstraat', houseNo: '12a', zipCode: '1234 AB', city: 'Utrecht', country: 'NL', phone: '' }
const LABEL = /^\s*(?:(?:aflever|lever|bezorg|verzend)\s?adres|afleveren\s+(?:op|aan|bij)|leveren\s+(?:op|aan|bij)|bezorgen\s+(?:op|aan|bij)|verzenden\s+(?:naar|aan)|adres|naam)\s*[:\-–]?\s*/i;
const INLINE_LABEL = /(?:(?:aflever|lever|bezorg|verzend)\s?adres|adres)\s*[:\-–]\s*/i;
const PHONE = /(?:\+31|0031|0)[\s\-.]?(?:\d[\s\-.]?){9}(?!\d)/;
const COUNTRY_WORD = /[\s,]*\b(?:nederland|the netherlands|netherlands|holland|nl)\b\.?\s*$/i;

function parseRemarkAddress(text) {
  const raw = String(text || '').replace(/\r/g, '');
  if (!raw.trim()) return null;

  const zips = [...raw.matchAll(/(?<![\dA-Za-z])(\d{4})\s?([A-Za-z]{2})(?![A-Za-z\d])/g)];
  const distinct = new Set(zips.map((m) => `${m[1]}${m[2].toUpperCase()}`));
  if (distinct.size !== 1) return null;
  const zip = zips[0];
  const zipCode = `${zip[1]} ${zip[2].toUpperCase()}`;

  // Stukjes tekst: per regel, en binnen een regel per komma of puntkomma.
  const split = (s) => s.split(/\n|[;,]|\s[|\-–]\s/).map((x) => x.trim()).filter(Boolean);
  const before = split(raw.slice(0, zip.index));
  const afterRaw = raw.slice(zip.index + zip[0].length);

  // Plaats: wat direct achter de postcode staat, tot het einde van de regel of de komma.
  let city = (afterRaw.split(/\n|[;,]/)[0] || '').replace(PHONE, ' ').replace(COUNTRY_WORD, '').replace(/^[\s\-:]+|[\s.\-:]+$/g, '');
  // Achter de plaats mag nog tekst staan ("Utrecht tel 06..", "Utrecht bellen voor levering"): alleen de plaatsnaam telt.
  city = city.split(/\.\s|\s[|\-–]\s|\s+(?:tel|telefoon|mob|mobiel|t\.|bel|bellen|graag|let op|tav|t\.a\.v\.)(?![a-z])/i)[0].replace(/[\s.\-:]+$/g, '').trim();
  if (!city || /\d/.test(city) || city.length > 40) return null;

  // Straat en huisnummer: het stukje vlak voor de postcode.
  // Staat er een zin voor ("Graag voor 12 uur. Adres: Plein 1945 12-B"), dan telt alleen wat na "adres:" komt.
  const streetPart = (before.pop() || '').split(INLINE_LABEL).pop().replace(LABEL, '').replace(/[\s\-–:]+$/, '');
  const { street, houseNo } = splitStreet(streetPart);
  if (!street || !houseNo || /^\d/.test(street) || street.length > 60) return null;

  // Naam: het stukje daarvoor, als dat op een naam lijkt.
  // Een regel "t.a.v. Kees" is de contactpersoon; de naam staat dan een regel hoger.
  const ATT = /^(?:t\.?\s?a\.?\s?v\.?|attn\.?|contact(?:persoon)?)\s*:?\s*/i;
  const tidy = (x) => String(x || '').split(INLINE_LABEL).pop().replace(LABEL, '').trim();
  const usable = (x) => x.length >= 2 && x.length <= 60 && !PHONE.test(x) && !/\d{3,}/.test(x);
  let name = tidy(before.pop());
  let contact = '';
  if (ATT.test(name)) {
    contact = name.replace(ATT, '').trim();
    name = tidy(before.pop());
  }
  if (!usable(name)) name = '';
  if (!usable(contact)) contact = '';
  if (!name && contact) { name = contact; contact = ''; }

  const tel = PHONE.exec(raw.replace(zip[0], ' '));
  const phone = tel ? tel[0].replace(/[\s\-.]/g, '') : '';

  return { name, contact, street, houseNo, zipCode, city, country: 'NL', phone };
}

// Is het voorstel hetzelfde adres als dat uit Exact? Dan hoeft niemand iets te kiezen.
function sameAddress(a, b) {
  const k = (x) => `${String(x?.zipCode || '').replace(/\s/g, '').toUpperCase()}|${String(x?.houseNo || '').replace(/\s/g, '').toUpperCase()}`;
  return Boolean(a && b) && k(a) === k(b);
}

module.exports = { splitStreet, formatZip, parseRemarkAddress, sameAddress };
