// Versturen van mail via Brevo (https://api.brevo.com/v3/smtp/email).
// Railway laat geen uitgaande SMTP toe, daarom de HTTPS-koppeling. De sleutel staat in BREVO_API_KEY.
const URL = 'https://api.brevo.com/v3/smtp/email';

const validEmail = (s) => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(String(s || '').trim());

// Het bericht zoals Brevo het wil hebben. Los van het versturen, zodat het te testen is.
function payload({ from, to, replyTo, subject, html, text, attachments = [] }) {
  const body = {
    sender: { name: from.name, email: from.email },
    to: [{ email: to.email, ...(to.name ? { name: to.name } : {}) }],
    subject,
    htmlContent: html,
    textContent: text,
  };
  if (replyTo) body.replyTo = { email: replyTo };
  if (attachments.length) body.attachment = attachments.map((a) => ({ name: a.name, content: Buffer.from(a.content).toString('base64') }));
  return body;
}

async function send(apiKey, message, { timeoutMs = 10000 } = {}) {
  if (!apiKey) throw new Error('Er is geen maildienst gekoppeld (BREVO_API_KEY ontbreekt).');
  if (!validEmail(message.to && message.to.email)) throw new Error(`Geen geldig mailadres: "${(message.to && message.to.email) || ''}".`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload(message)),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Brevo weigert de mail (${res.status}): ${data.message || data.code || 'onbekende fout'}`);
    return { messageId: data.messageId || '' };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Brevo reageert niet op tijd.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { send, payload, validEmail };
