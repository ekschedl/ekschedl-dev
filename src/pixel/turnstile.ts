// Datei: Lädt das Cloudflare-Turnstile-Skript und stellt seine Schnittstelle bereit.
export type Turnstile = {
  render: (container: HTMLElement, options: {
    sitekey: string
    action: string
    size: 'flexible' | 'compact'
    execution?: 'render' | 'execute'
    appearance?: 'always' | 'execute' | 'interaction-only'
    callback: (token: string) => void
    'expired-callback': () => void
    'error-callback': () => void
  }) => string | undefined

  reset: (widgetId: string) => void
  remove: (widgetId: string) => void
  execute: (widgetId: string) => void
}

let turnstileScript: Promise<void> | undefined

// Liest die Turnstile-Schnittstelle aus dem Browser.
// Ohne diese Funktion: Der Code könnte die geladene Turnstile-Schnittstelle nicht aufrufen.
export function turnstileApi() {
  return (window as Window & {
    turnstile?: Turnstile
  }).turnstile
}

// Lädt das Turnstile-Skript bei Bedarf und teilt einen laufenden Ladevorgang zwischen Aufrufen.
// Ohne diese Funktion: Die Sicherheitsprüfung könnte im Browser nicht starten.
export function loadTurnstile() {
  if (turnstileApi()) return Promise.resolve()

  turnstileScript ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')

    script.src =
      'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

    script.async = true

    const timeout = window.setTimeout(fail, 15000)

    function fail() {
      window.clearTimeout(timeout)
      script.onload = null
      script.onerror = null
      script.remove()
      turnstileScript = undefined
      reject(new Error('Turnstile could not be loaded'))
    }

    script.onload = () => {
      window.clearTimeout(timeout)
      if (turnstileApi()) resolve()
      else fail()
    }
    script.onerror = fail

    document.head.append(script)
  })

  return turnstileScript
}
