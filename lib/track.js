'use strict';
// Volgpagina voor kantoor: van een verkoopordernummer naar de pagina van de vervoerder.
// De knop "Track & trace" op de verkooporder in Exact opent /tt?order=<nummer>. Is er precies één
// zending met één nummer, dan gaat de browser direct door naar PostNL of Parts Express; anders
// komt er een kort lijstje. De pagina staat open (zonder aanmelden, besluit Jeremy 14 december 2026)
// en toont daarom geen klantnaam of adres; wel zit er een rem op het aantal aanvragen per adres.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Alleen doorsturen naar de vervoerders zelf, wat er ook in het logboek staat.
// nShift geeft de volglink van PostNL als http://. In de mail en op het scherm tonen we alleen https-links,
// dus zonder deze stap viel de knop "Volg je zending" bij elke PostNL-zending weg (gemeld door Jeremy,
// 15 december 2026). PostNL en Parts Express zijn beide via https bereikbaar.
const httpsUrl = (url) => String(url || '').trim().replace(/^http:\/\//i, 'https://');

const CARRIER_HOST = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:postnl\.nl|partsexpress\.nl)(?:[/?#]|$)/i;
const safeUrl = (url) => (CARRIER_HOST.test(String(url || '')) ? String(url).replace(/^http:/i, 'https:') : '');

// De bewaarde volglink hoort bij het eerste nummer; voor de andere colli wisselen we het nummer om.
function linkFor(storedUrl, numbers, number) {
  const url = safeUrl(storedUrl);
  if (!url) return '';
  const inUrl = numbers.find((n) => n && url.includes(n));
  if (!inUrl) return number === numbers[0] ? url : '';
  return url.split(inUrl).join(number);
}

// Alle zendingen van één verkooporder uit het verzendlog. scope: { division, env } van nu.
function shipments(log, orderNumber, profiles, scope) {
  const order = String(orderNumber);
  const mine = log.filter(
    (e) => e.ok && String(e.salesOrderNumber ?? '') === order && e.tracking &&
      (!scope || (String(e.division) === String(scope.division) && e.env === scope.env))
  );
  const groups = new Map();
  for (const e of mine) {
    const key = e.group || e.reference || e.tracking;
    const g = groups.get(key) || { at: e.at, profile: e.profile, tracking: e.tracking, trackingUrl: '', packages: 0, deliveries: [] };
    if (e.at < g.at) g.at = e.at;
    g.trackingUrl = g.trackingUrl || e.trackingUrl || '';
    g.packages += Number(e.packages) || 0;
    if (e.deliveryNumber && !g.deliveries.includes(e.deliveryNumber)) g.deliveries.push(e.deliveryNumber);
    groups.set(key, g);
  }
  return [...groups.values()]
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .map((g) => {
      const profile = profiles.find((p) => p.code === g.profile) || {};
      const day = new Date(g.at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
      if (!profile.carrier) return { day, carrier: profile.group || '', handover: profile.done || String(g.tracking).toLowerCase(), deliveries: g.deliveries, links: [] };
      const numbers = [...new Set(String(g.tracking).split(',').map((s) => s.trim()).filter(Boolean))];
      return {
        day, carrier: profile.group || '', packages: g.packages || numbers.length, deliveries: g.deliveries,
        links: numbers.map((n) => ({ number: n, url: linkFor(g.trackingUrl, numbers, n) })),
      };
    });
}

// Eén zending met één nummer en een geldige link: daar kan de browser direct heen.
function direct(list) {
  if (list.length !== 1 || list[0].links.length !== 1) return '';
  return list[0].links[0].url;
}

const dayText = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

function page(orderNumber, list, { message = '' } = {}) {
  const rows = list.map((s) => {
    const deliveries = s.deliveries.length ? ` · levering ${s.deliveries.map(esc).join(', ')}` : '';
    if (!s.links.length) return `<section><h2>${esc(s.carrier)}: ${esc(s.handover)}</h2><p class="muted">${esc(dayText(s.day))}${deliveries}</p></section>`;
    const buttons = s.links.map((l, i) =>
      l.url
        ? `<a class="btn" href="${esc(l.url)}" rel="noreferrer">${s.links.length > 1 ? `Volgen (${i + 1} van ${s.links.length})` : 'Volg de zending'} <span>${esc(l.number)}</span></a>`
        : `<div class="btn off">${esc(l.number)} <span>geen volglink bewaard</span></div>`
    ).join('');
    return `<section><h2>${esc(s.carrier)}</h2><p class="muted">Verzonden op ${esc(dayText(s.day))} · ${s.packages} ${s.packages === 1 ? 'collo' : 'colli'}${deliveries}</p><div class="btns">${buttons}</div></section>`;
  }).join('');
  const empty = message || `Voor order ${esc(orderNumber)} is in de verzendterminal nog geen zending geboekt. Zendingen van vóór 11 december 2026 liepen via BizBloqs en staan hier niet in.`;
  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>Track &amp; trace${orderNumber ? ` · order ${esc(orderNumber)}` : ''}</title>
<style>
body{margin:0;background:#F6F4F3;color:#120624;font:16px/1.45 Montserrat,system-ui,-apple-system,'Segoe UI',sans-serif}
header{background:#261442;color:#fff;padding:14px 24px;font:500 17px Jost,Futura,'Century Gothic',sans-serif}
main{max-width:640px;margin:0 auto;padding:24px;display:flex;flex-direction:column;gap:16px}
h1{font:600 26px Jost,Futura,'Century Gothic',sans-serif;color:#261442;margin:0}
section,.empty{background:#fff;border:1px solid #DEDBE5;border-radius:12px;padding:18px 20px}
h2{font-size:17px;margin:0 0 2px}
.muted{color:#5E5A66;margin:0}
.btns{display:flex;flex-direction:column;gap:8px;margin-top:14px}
.btn{display:flex;justify-content:space-between;gap:12px;align-items:center;min-height:48px;padding:0 18px;border-radius:999px;background:#FCDA63;color:#120624;font-weight:600;text-decoration:none}
.btn span{font-weight:500;font-variant-numeric:tabular-nums}
.btn.off{background:#ECEAF1;color:#5E5A66}
a.btn:focus-visible{outline:3px solid #9EA3D9;outline-offset:2px}
</style></head>
<body><header>Kisch · Track &amp; trace</header>
<main>${orderNumber ? `<h1>Order ${esc(orderNumber)}</h1>` : ''}${rows || `<div class="empty">${empty}</div>`}</main>
</body></html>`;
}

// Rem: hoogstens `max` aanvragen per adres per minuut. In het geheugen; een herstart wist de teller.
function limiter(max = 30, windowMs = 60 * 1000, now = () => Date.now()) {
  const hits = new Map();
  return (ip) => {
    const t = now();
    if (hits.size > 5000) for (const [k, v] of hits) if (t - v[v.length - 1] > windowMs) hits.delete(k);
    const mine = (hits.get(ip) || []).filter((x) => t - x < windowMs);
    mine.push(t);
    hits.set(ip, mine);
    return mine.length <= max;
  };
}

module.exports = { shipments, direct, page, limiter, linkFor, safeUrl, httpsUrl };
