const MAX_BODY_BYTES = 64 * 1024
const MAX_ENTRIES_PER_MINUTE = 120
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function response(status, error, headers = {}) {
  const options = { status, headers: { 'Cache-Control': 'no-store', ...headers } }
  return error ? Response.json({ error }, options) : new Response(null, options)
}

async function readInput(request) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(body + decoder.decode())
      bytes += value.byteLength
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel()
        return null
      }
      body += decoder.decode(value, { stream: true })
    }
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

export async function onRequestPost({ request, env }) {
  const { origin, hostname } = new URL(request.url)
  if (request.headers.get('Origin') !== origin) return response(403, 'origin')
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    return response(415, 'content_type')
  }
  if (!env.DB || !env.PIXEL_CHAT_TURNSTILE_SECRET_KEY) return response(503, 'unavailable')

  // Eingaben überprüfen
  const input = await readInput(request)
  const { question, answer, token, requestId } = input ?? {}
  if (
    typeof question !== 'string' || !question.trim() || question.length > 500 ||
    typeof answer !== 'string' || !answer.trim() || answer.length > 10000 ||
    typeof token !== 'string' || !token || token.length > 2048 ||
    typeof requestId !== 'string' || !UUID_V4.test(requestId)
  ) return response(400, 'input')

  try {
    // Turnstile überprüfen
    const verification = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: env.PIXEL_CHAT_TURNSTILE_SECRET_KEY, response: token }),
      signal: AbortSignal.timeout(8000)
    })
    if (!verification.ok) return response(503, 'verification_unavailable')
    const result = await verification.json()
    if (!result.success || result.hostname !== hostname || result.action !== 'pixel_history') {
      return response(403, 'verification')
    }

    // Neue Frage und Antwort speichern. Wiederholungen und das Limit werden atomar geprüft.
    const id = requestId.toLowerCase()
    const saved = await env.DB.prepare(`
      INSERT INTO chat_history (request_id, question, answer, created_at)
      SELECT ?, ?, ?, datetime('now')
      WHERE (
        SELECT COUNT(*) FROM chat_history
        WHERE datetime(created_at) >= datetime('now', '-1 minute')
      ) < ?
      ON CONFLICT(request_id) DO NOTHING
    `).bind(id, question, answer, MAX_ENTRIES_PER_MINUTE).run()
    if (saved.meta.changes > 0) return response(201)

    const existing = await env.DB.prepare(
      'SELECT question, answer FROM chat_history WHERE request_id = ?'
    ).bind(id).first()
    if (existing) {
      return existing.question === question && existing.answer === answer
        ? response(204)
        : response(409, 'request_id_conflict')
    }
    return response(429, 'rate_limit', { 'Retry-After': '60' })
  } catch {
    return response(503, 'unavailable')
  }
}
