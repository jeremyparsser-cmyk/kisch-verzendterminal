'use strict';
// Datums zonder tijd, zoals Exact ze voor een leverdatum geeft ("2026-12-15").

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });

// Alleen een datum die nog moet komen is een verwachting. Een leverdatum van vandaag of eerder is
// de oorspronkelijke afspraak die niet gehaald is: die zetten we niet als belofte op een pakbon.
function upcoming(iso) {
  const day = String(iso || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day > today() ? day : '';
}

// "15 december", met het jaar erbij als dat niet dit jaar is.
function dayMonth(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return '';
  const sameYear = day.slice(0, 4) === today().slice(0, 4);
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
}

module.exports = { today, upcoming, dayMonth };
