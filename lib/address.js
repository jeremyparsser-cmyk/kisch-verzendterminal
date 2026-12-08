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

module.exports = { splitStreet, formatZip };
