// Datei: Liest JSON-Anfragen mit einer festen Größenbegrenzung.
// Ohne diese Funktion: Die Endpunkte müssten den Anfrageinhalt selbst lesen und begrenzen.
export async function readJsonBody(request, maxBytes) {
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
      if (bytes > maxBytes) {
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

