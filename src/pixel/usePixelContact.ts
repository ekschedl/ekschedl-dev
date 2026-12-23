// Datei: Steuert Kontaktformular, Turnstile-Prüfung und Nachrichtenversand.
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { turnstileApi, loadTurnstile } from './turnstile'

// Verwaltet das Kontaktformular und seine Sicherheitsprüfung.
// Ohne diese Funktion: Formularzustand und Versand wären hier nicht verbunden.
export function usePixelContact() {
  // Eigenständiges Kontaktformular. Die Nachricht geht über die Server-Schnittstelle an Resend.
  const contactOpen = ref(false)
  const contactTrigger = ref<HTMLButtonElement | null>(null)
  const contactBack = ref<HTMLButtonElement | null>(null)
  const contactEmail = ref('')
  const contactMessage = ref('')
  // Für Besucher unsichtbares Feld zum Erkennen automatisch ausgefüllter Spam-Nachrichten.
  const contactWebsite = ref('')
  const contactState = ref<'idle' | 'sending' | 'sent' | 'error' | 'unavailable'>('idle')
  // Gleicher Inhalt behält beim Wiederholen dieselbe Kennung, damit Resend Doppelversand vermeiden kann.
  let contactAttempt: { body: string; requestId: string } | undefined

  // Turnstile prüft das Kontaktformular vor dem Versand. Der Token wird mit der Nachricht gesendet.
  const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim()
  const turnstileContainer = ref<HTMLDivElement | null>(null)
  const turnstileToken = ref('')
  const turnstileFailed = ref(false)

  let turnstileWidget: string | undefined
  let disposed = false

  // Öffnet das Kontaktformular und startet die Turnstile-Prüfung.
// Beim Öffnen zeigen wir das Formular und starten die Sicherheitsprüfung.
  // Ohne diese Funktion: Das Kontaktformular würde über diesen Weg nicht geöffnet.
  async function showContact() {
    contactOpen.value = true
// Wir warten, bis Vue die Ansicht aktualisiert hat. Danach kann der Fokus wechseln.
    await nextTick()
    contactBack.value?.focus({ preventScroll: true })
    void prepareContactVerification()
  }

  // Wechselt vom Kontaktformular zurück zum Chat.
  // Ohne diese Funktion: Der Zurück-Button könnte die Kontaktansicht nicht verlassen.
  async function returnToChat() {
    contactOpen.value = false
    await nextTick()
    contactTrigger.value?.focus({ preventScroll: true })
  }

  // Startet die Sicherheitsprüfung beim Öffnen der Kontaktansicht.
  // Ohne diese Funktion: Das Kontaktformular hätte keinen Turnstile-Nachweis für den Versand.
  async function prepareContactVerification() {
    if (!contactOpen.value || !turnstileSiteKey || turnstileWidget !== undefined) return

    turnstileFailed.value = false

    try {
      await loadTurnstile()

      if (
        disposed ||
        !contactOpen.value ||
        !turnstileContainer.value ||
        turnstileWidget !== undefined
      ) return

      const api = turnstileApi()
      if (!api) throw new Error('Turnstile unavailable')

      turnstileWidget = api.render(turnstileContainer.value, {
        sitekey: turnstileSiteKey,
        action: 'pixel_contact',
        size: turnstileContainer.value.clientWidth < 300 ? 'compact' : 'flexible',

        callback(token) {
          turnstileToken.value = token
          turnstileFailed.value = false
        },

        'expired-callback'() {
          turnstileToken.value = ''
        },

        'error-callback'() {
          turnstileToken.value = ''
          turnstileFailed.value = true
        }
      })

      if (turnstileWidget === undefined) {
        turnstileFailed.value = true
      }
    } catch {
      turnstileFailed.value = true
    }
  }

  // Turnstile beim Entfernen des Formulars aufräumen.
  onBeforeUnmount(() => {
    disposed = true

    if (turnstileWidget !== undefined) {
      turnstileApi()?.remove(turnstileWidget)
      turnstileWidget = undefined
    }
  })

  // Prüft die Kontaktdaten und sendet Nachricht, Turnstile-Token und Versandkennung an den Server.
  // Ohne diese Funktion: Die Nachricht würde nicht an die Kontaktfunktion gesendet.
  async function sendContactMessage() {
    if (
      contactState.value === 'sending' ||
      !turnstileToken.value
    ) return

    const email = contactEmail.value.trim()
    const message = contactMessage.value.trim()

    if (!email || !message) {
      contactState.value = 'error'
      return
    }

    const fields = {
      email,
      message,
      website: contactWebsite.value
    }

    const body = JSON.stringify(fields)

    if (contactAttempt?.body !== body) {
      contactAttempt = {
        body,
        requestId: crypto.randomUUID()
      }
    }

    contactState.value = 'sending'

    try {
// Der Browser schickt die Nachricht an die eigene Serverfunktion.
      const response = await fetch('/api/pixel-contact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          ...fields,
          requestId: contactAttempt.requestId,
          turnstileToken: turnstileToken.value
        })
      })

      if (
        response.status === 503 ||
        response.status === 404 ||
        !response.headers
          .get('Content-Type')
          ?.includes('application/json')
      ) {
        contactState.value = 'unavailable'
        return
      }

      const result = await response.json()

      if (!response.ok || result?.ok !== true) {
        contactState.value = 'error'
        return
      }

      contactEmail.value = ''
      contactMessage.value = ''
      contactWebsite.value = ''
      contactAttempt = undefined
      contactState.value = 'sent'
    } catch {
      contactState.value = 'error'
    } finally {
      // Für einen weiteren Versand muss Turnstile einen neuen Token ausstellen.
      turnstileToken.value = ''

      if (turnstileWidget !== undefined) {
        turnstileApi()?.reset(turnstileWidget)
      }
    }
  }

  return {
    contactOpen, contactTrigger, contactBack,
    contactEmail, contactMessage, contactWebsite, contactState,
    turnstileSiteKey, turnstileContainer, turnstileToken, turnstileFailed,
    showContact, returnToChat, sendContactMessage
  }
}
