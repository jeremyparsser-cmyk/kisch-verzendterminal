// Rem op het raden van de aanmeldcode. De terminal staat open op internet, dus
// zonder rem kan iemand onbeperkt codes proberen.
//
// Twee tellers, allebei in het geheugen (een herstart wist ze):
// - per adres (IP): na 5 foute codes 15 minuten wachten;
// - per pakstation, over alle adressen samen: na 10 foute codes binnen een uur is
//   aanmelden op dat pakstation een uur dicht. Wie al aangemeld is, werkt gewoon door.
const MIN = 60 * 1000;

const RULES = {
  ip: { max: 5, windowMs: 15 * MIN, lockMs: 15 * MIN },
  station: { max: 10, windowMs: 60 * MIN, lockMs: 60 * MIN },
};

function create(rules = RULES, now = () => Date.now()) {
  const state = new Map(); // "ip:1.2.3.4" of "station:1" -> { fails: [tijdstippen], lockedUntil }

  const keys = (ip, stationId) => [
    ['ip', `ip:${ip || 'onbekend'}`],
    ['station', `station:${stationId || 'onbekend'}`],
  ];

  // Hoeveel milliseconden moet deze aanmelder nog wachten? 0 = mag proberen.
  function waitMs(ip, stationId) {
    let wait = 0;
    for (const [, key] of keys(ip, stationId)) {
      const s = state.get(key);
      if (s && s.lockedUntil > now()) wait = Math.max(wait, s.lockedUntil - now());
    }
    return wait;
  }

  // Een foute code noteren. Geeft terug welke teller daardoor op slot ging ('' = geen).
  function fail(ip, stationId) {
    let locked = '';
    for (const [kind, key] of keys(ip, stationId)) {
      const rule = rules[kind];
      const s = state.get(key) || { fails: [], lockedUntil: 0 };
      s.fails = s.fails.filter((t) => now() - t < rule.windowMs);
      s.fails.push(now());
      if (s.fails.length >= rule.max) {
        s.lockedUntil = now() + rule.lockMs;
        s.fails = [];
        locked = locked || kind;
      }
      state.set(key, s);
    }
    return locked;
  }

  // Goede code: de teller van dit adres begint opnieuw. De teller van het pakstation
  // loopt gewoon af, anders zou een geslaagde aanmelding een aanval nieuwe kansen geven.
  function success(ip) {
    state.delete(`ip:${ip || 'onbekend'}`);
  }

  // Oude tellers opruimen, zodat het geheugen niet volloopt bij veel verschillende adressen.
  function sweep() {
    for (const [key, s] of state) {
      const rule = rules[key.split(':')[0]];
      if (s.lockedUntil <= now() && !s.fails.some((t) => now() - t < rule.windowMs)) state.delete(key);
    }
  }

  return { waitMs, fail, success, sweep, size: () => state.size };
}

module.exports = { create, RULES };
