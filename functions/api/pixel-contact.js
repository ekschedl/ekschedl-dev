// Datei: Prüft Kontaktanfragen und versendet Nachrichten über Resend.
import { readJsonBody } from '../../src/server/readJsonBody.js'
// Server-Schnittstelle für Kontaktanfragen. Prüft den Turnstile-Nachweis und versendet die Nachricht über Resend.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_BODY_BYTES = 16000
const DAILY_SEND_LIMIT = 30

// Erstellt eine HTTP-Antwort mit dem angegebenen Status.
function response(/** @type {number} */ status) {
  return Response.json({ ok: status === 200 }, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  })
}

/**
 * @param {{request: Request, env: {
 *   DB?: D1Database,
 *   RESEND_API_KEY?: string,
 *   PIXEL_CONTACT_TO?: string,
 *   PIXEL_CONTACT_FROM?: string,
 *   TURNSTILE_SECRET_KEY?: string
 * }}} context
 */
// Ohne diese Funktion: Der betreffende Server-Endpunkt könnte POST-Anfragen nicht bearbeiten.
export async function onRequestPost({ request, env }) {
// Wir prüfen, ob die Anfrage von derselben Website kommt.
  const origin = request.headers.get('Origin')
  const url = new URL(request.url)
  if (origin !== url.origin) return response(403)
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    return response(415)
  }

// Der gemeinsame Leser begrenzt die Datenmenge und liest das JSON.
  const form = await readJsonBody(request, MAX_BODY_BYTES)
  if (!form || typeof form !== 'object') return response(400)
// Das versteckte Feld bleibt bei normalen Eingaben leer. Ein gefülltes Feld kann auf einen Bot hinweisen.
  if (form.website) return response(400)

// Wir entfernen überflüssige Leerzeichen von Adresse und Nachricht.
  const replyTo = typeof form.email === 'string' ? form.email.trim() : ''
  const message = typeof form.message === 'string' ? form.message.trim() : ''
  const requestId = form.requestId
// Ungültige oder zu lange Eingaben werden vor dem Versand abgewiesen.
  if (replyTo.length > 254 || !EMAIL_PATTERN.test(replyTo) ||
      !message || message.length > 3000 ||
      typeof requestId !== 'string' || !/^[\da-f-]{36}$/i.test(requestId)) {
    return response(400)
  }

// Für den Versand müssen Datenbank und Schlüssel eingerichtet sein.
  if (!env.DB || !env.RESEND_API_KEY || !env.PIXEL_CONTACT_TO || !env.TURNSTILE_SECRET_KEY) return response(503)

  const token = form.turnstileToken
  if (typeof token !== 'string' || !token || token.length > 2048) return response(422)
// Der Server lässt Cloudflare den Nachweis aus dem Browser prüfen.
  const challenge = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token })
  const clientIp = request.headers.get('CF-Connecting-IP')
  if (clientIp) challenge.set('remoteip', clientIp)
  try {
    const verified = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: challenge,
      signal: AbortSignal.timeout(8000)
    })
    if (!verified.ok) return response(503)
    const result = await verified.json()
    if (result.success !== true || result.hostname !== url.hostname || result.action !== 'pixel_contact') {
      return response(422)
    }
  } catch {
    return response(503)
  }

  // Erst gültige Turnstile-Nachweise zählen. Die Datenbank speichert nur die Tagesanzahl.
  try {
    const quota = await env.DB.prepare(
      `INSERT INTO pixel_contact_quota (id, day, attempts)
       VALUES (1, date('now'), 1)
       ON CONFLICT(id) DO UPDATE SET
         day = excluded.day,
         attempts = CASE WHEN day = excluded.day THEN attempts + 1 ELSE 1 END
       WHERE day <> excluded.day OR attempts < ?`
    ).bind(DAILY_SEND_LIMIT).run()

    if (quota.meta.changes === 0) return response(429)
  } catch {
    return response(503)
  }

// Erst nach Prüfung und Tageslimit schicken wir die Nachricht an Resend.
  try {
    const sent = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `pixel-contact/${requestId}`
      },
      body: JSON.stringify({
        from: env.PIXEL_CONTACT_FROM || 'Pixel <onboarding@resend.dev>',
        to: [env.PIXEL_CONTACT_TO],
        reply_to: replyTo,
        subject: 'Neue Nachricht über Pixel',
        text: `Antwortadresse: ${replyTo}\n\n${message}`
      }),
      signal: AbortSignal.timeout(10000)
    })
    if (!sent.ok) return response(502)
    const result = await sent.json()
    return response(typeof result?.id === 'string' && result.id ? 200 : 502)
  } catch {
    return response(502)
  }
}
