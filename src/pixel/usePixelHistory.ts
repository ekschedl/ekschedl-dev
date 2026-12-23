// Datei: Speichert Pixel-Fragen und Antworten mit Turnstile-Prüfung in der Historie.
import { ref, onBeforeUnmount } from 'vue'
import { turnstileApi, loadTurnstile } from './turnstile'

// Verwaltet die Speicherung des Chatverlaufs.
export function usePixelHistory() {

  const historySiteKey =
    import.meta.env.VITE_PIXEL_CHAT_TURNSTILE_SITE_KEY?.trim()

  const historyContainer = ref<HTMLDivElement | null>(null)

  let historyWidget: string | undefined
  const historyEnabled = Boolean(historySiteKey)
  let queue = Promise.resolve()
  let disposed = false
  let cancelVerification: (() => void) | undefined

  // Neuen Turnstile-Token erzeugen
  async function getHistoryToken(): Promise<string> {

    if (!historySiteKey) {
      throw new Error('Missing Turnstile Site Key')
    }

    await loadTurnstile()

    const api = turnstileApi()
    const container = historyContainer.value

    if (!api || !container || disposed) {
      throw new Error('Turnstile unavailable')
    }

    return new Promise<string>((resolve, reject) => {

      let settled = false
      const timeout = window.setTimeout(() => {
        fail('Turnstile timeout')
      }, 60000)

      function finish() {
        if (settled) return false
        settled = true
        window.clearTimeout(timeout)
        cancelVerification = undefined
        return true
      }

      function fail(message: string) {
        if (finish()) reject(new Error(message))
      }

      cancelVerification = () => fail('Verification cancelled')

      try {
        historyWidget = api.render(container, {
          sitekey: historySiteKey,
          action: 'pixel_history',
          size: 'flexible',
          execution: 'execute',
          appearance: 'interaction-only',

          callback(token) {
            if (finish()) resolve(token)
          },

          'expired-callback'() {
            fail('Token expired')
          },

          'error-callback'() {
            fail('Verification failed')
          }
        })

        if (historyWidget === undefined) {
          fail('Widget unavailable')
          return
        }

        api.execute(historyWidget)

      } catch {
        fail('Turnstile could not start')
      }
    })
  }

  // Frage und Antwort speichern. Die Kennung bleibt bei allen Versuchen gleich.
  async function sendEntry(entry: { requestId: string; question: string; answer: string }) {
    for (let attempt = 0; attempt < 3 && !disposed; attempt++) {
      let delay = 1000 * (attempt + 1)
      try {
        const token = await getHistoryToken()
        if (disposed) return

        const response = await fetch('/api/pixel-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...entry, token }),
          signal: AbortSignal.timeout(12000),
          keepalive: true
        })

        if (response.ok) return
        if (response.status === 429) {
          delay = 60000
        } else if (response.status < 500 && response.status !== 403 && response.status !== 408) {
          break
        }
      } catch {
        // Ein neuer Versuch benötigt einen frischen Turnstile-Token.
      } finally {
        if (historyWidget !== undefined) {
          turnstileApi()?.remove(historyWidget)
          historyWidget = undefined
        }
      }

      if (attempt < 2 && !disposed) {
        await new Promise(resolve => window.setTimeout(resolve, delay))
      }
    }

    if (!disposed) console.warn('Chat history could not be saved')
  }

  // Stellt einen Verlaufseintrag in die Speicherwarteschlange.
  function saveChatHistory(question: string, answer: string) {
    if (!historyEnabled || disposed) return

    const entry = { requestId: crypto.randomUUID(), question, answer }
    queue = queue.then(() => sendEntry(entry)).catch(() => {
      console.warn('Chat history could not be saved')
    })
  }

  // Beim Entfernen der Komponente aufräumen
  onBeforeUnmount(() => {
    disposed = true
    cancelVerification?.()

    if (historyWidget !== undefined) {
      turnstileApi()?.remove(historyWidget)
      historyWidget = undefined
    }
  })

  return {
    historyEnabled,
    historyContainer,
    saveChatHistory
  }
}
