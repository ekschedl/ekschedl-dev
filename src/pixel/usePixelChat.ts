// Datei: Steuert Fragen, lokale Antworten, KI-Anfragen und die Chat-Anzeige.
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
// Erkennt das Thema einer Frage und sucht passende Antworten im FAQ-Katalog.
import {
  detectAssistantLanguage, //Erkennt die Sprache der Frage
  findKnowledgeTopics, //Sucht passende Wissensthemen
  findEmployerFaqAnswer, //	Sucht vorbereitete FAQ-Antworten
  getEmployerFaqQuestions, //	Holt bestimmte Fragen aus dem FAQ-Katalog
  isSkillFollowUp, //Erkennt bestimmte Anschlussfragen zu Fähigkeiten
  javascriptTopicKey, //Kennung des JavaScript-Themas
  type FollowUpKind //TypeScript-Typ für Anschlussfragen
} from './questionMatching'
import { usePixelContact } from './usePixelContact'
import { usePixelHistory } from './usePixelHistory'
import { cvPath, unoWebDemoUrl } from '../data/portfolioData'

// Verbindet die Chatsteuerung mit der Pixel-Oberfläche.
// Ohne diese Funktion: Die Oberfläche hätte keine Steuerung für Fragen und Antworten.
export function usePixelChat(emit: (event: 'openProject', mouseEvent: MouseEvent, projectId: string) => void) {
  // i18n liefert die gewählte Website-Sprache und die übersetzten Texte.
  const { locale, t } = useI18n({ useScope: 'global' })

  // Dialog, aktuelle Eingabe und zuletzt abgeschickte Frage für die Anzeige.
  const assistantDialog = ref<HTMLDialogElement | null>(null)
  const assistantScroll = ref<HTMLDivElement | null>(null)
  const questionTurn = ref<HTMLDivElement | null>(null)
  const assistantQuestion = ref('')
  const submittedQuestion = ref('')
  const replyExpanded = ref(false)

  // Enthält eine direkte Antwort aus den 350 Arbeitgeberfragen der erkannten Sprache.
  const employerFaqReply = ref<string | null>(null)
  const employerFaqLinksToPortfolio = ref(false)
  const employerFaqDemoUrl = ref<string | null>(null)

  // Dieser Build-Schalter aktiviert KI-Anfragen. Auch der Server muss den Pilot freigeben.
// Der Schalter kommt aus der Build-Konfiguration. Nur bei "true" wird die KI angefragt.
  const aiPilotEnabled = import.meta.env.VITE_PIXEL_AI_PILOT === 'true'
  const aiReply = ref('')
  const aiPending = ref(false)
  let aiRequest: AbortController | undefined
  let questionSequence = 0
  let disposed = false

  onBeforeUnmount(() => {
    disposed = true
    aiRequest?.abort()
  })

  const { historyEnabled, historyContainer, saveChatHistory } = usePixelHistory()
  const {
    contactOpen, contactTrigger, contactBack,
    contactEmail, contactMessage, contactWebsite, contactState,
    turnstileSiteKey, turnstileContainer, turnstileToken, turnstileFailed,
    showContact, returnToChat, sendContactMessage
  } = usePixelContact()

  type AssistantTopic = ReturnType<typeof findKnowledgeTopics>[number]

  // Erkennt Rückverweise wie „dieses Projekt“ für Anschlussfragen.
  const projectReference =
    /(?<!\p{L})(?:dies(?:es|em|en) Projekt|(?:this|that) project|этот проект|этом проекте|этого проекта)(?!\p{L})/iu

  // Merkt sich das letzte eindeutige Thema und die Themen der aktuellen Antwort.
  const lastTopic = ref<AssistantTopic | null>(null)
  const currentTopics = ref<AssistantTopic[]>([])
  const followUp = ref<FollowUpKind | 'unknown' | null>(null)

  // Prüft, ob ein Thema zum Portfolio gehört.
  function isPortfolioTopic(topic: AssistantTopic) {
    return Boolean(topic.project) || topic.answerKey === 'assistant.overview.projects'
  }

// Ein Projektlink ist nur eindeutig, wenn genau ein Projekt erkannt wurde.
  const answerProject = computed(() =>
    currentTopics.value.length === 1 ? currentTopics.value[0]?.project : undefined
  )

  const answerIncludesCv = computed(() =>
    currentTopics.value.some(topic => topic.detailsPath === cvPath)
  )

// Für eine einzelne Projektantwort verlinken wir das Projekt. Für Übersichten nutzen wir die Projektliste.
  const answerPortfolioLink = computed(() => {
    if (answerProject.value) {
      return followUp.value ? undefined : `/#${answerProject.value.id}`
    }

    const showOverview = aiReply.value
      ? currentTopics.value.length === 1 && currentTopics.value.some(isPortfolioTopic)
      : employerFaqLinksToPortfolio.value
    return showOverview ? '/#projects' : undefined
  })

  // Unterscheidet Anschlussfragen nach Interesse, Technologien, Zeitraum und Aufgaben.
  const followUpPhrases: Record<FollowUpKind, RegExp> = {
    interest: /gemocht|gefallen|mochte|spaß|motiviert|gern|\b(like|liked|enjoy|enjoyed)\b|нрав|нарв|понрав|любил/iu,
    technology: /technolog|werkzeug|tech stack|\btools?\b|технолог|инструмент/iu,
    duration: /wie lange|welcher zeitraum|von wann|bis wann|how long|when did|как долго|сколько времени|когда/iu,
    tasks: /was .*gemacht|aufgaben|tätigkeit|what .*do|responsibilit|что .*делал|чем .*занимал|задач/iu
  }

  // Die Beispielfragen verwenden die übersetzten Einträge aus dem FAQ-Katalog.
  const suggestionCategories = {
    projects: [81, 108, 93, 86],
    education: [351, 31, 34, 32],
    experience: [41, 46, 63],
    collaboration: [13, 140, 144]
  } as const

  const suggestedCategories = computed(() =>
    Object.entries(suggestionCategories).map(([category, ids]) => ({
      category,
      questions: getEmployerFaqQuestions(ids, locale.value)
    }))
  )

  const openedCategory = ref<string | null>(null)
  const showExampleList = ref(true)
  const examplePanel = ref<HTMLElement | null>(null)
  const openedExamples = computed(() =>
    suggestedCategories.value.find(({ category }) => category === openedCategory.value)
  )

  // Merkt sich die geöffnete Kategorie der Beispielfragen.
  function updateOpenedCategory(category: string, event: Event) {
    const details = event.currentTarget as HTMLDetailsElement
    if (details.open) {
      openedCategory.value = category
      showExampleList.value = true
    } else if (openedCategory.value === category) {
      openedCategory.value = null
    }
  }

  // Diese Themen kann der Server direkt als Quellen zuordnen.
  const aiSourceTopics = new Set([
    'assistant.cvAnswer',
    'assistant.profileAnswer',
    'assistant.overview.projects',
    'assistant.educationAnswer', // Ausbildung im Überblick
    'assistant.learningAnswer', // Inhalte der Ausbildung
    'assistant.overview.experience', // Beruflicher Werdegang
    'assistant.overview.technologies', // Fähigkeiten und Technologien
    'assistant.personalReplies.softwareExperience.answer', // Praktische Entwicklungserfahrung
    'assistant.personalReplies.languages.answer', // Gesprochene Sprachen
    'assistant.personalReplies.teamwork.answer', // Zusammenarbeit
    'assistant.personalReplies.hours.answer', // Gewünschte Wochenstunden
    'assistant.personalReplies.workplace.answer' // Büro, Hybrid oder Remote
  ])

  // Die Frage bestimmt die Antwortsprache. Ohne Sprachhinweis gilt die Website-Sprache.
  const answerLanguage = computed(
    () => detectAssistantLanguage(submittedQuestion.value) ?? locale.value
  )

  // Holt einen Text per i18n-Schlüssel aus de.ts, en.ts oder ru.ts in der ermittelten Antwortsprache.
  // Ohne diese Funktion: Übersetzte Antworten könnten hier nicht über ihren Schlüssel geladen werden.
  function replyText(
    key: string,
    params: Record<string, string> = {}
  ) {
    return t(key, params, { locale: answerLanguage.value })
  }

  // Wählt eine hinterlegte Antwort zur Anschlussfrage oder einen Hinweis auf fehlende Angaben.
  // Ohne diese Funktion: Passende Texte für Anschlussfragen könnten hier nicht ausgewählt werden.
  function followUpText(
    topic: AssistantTopic,
    kind: FollowUpKind | 'unknown'
  ) {
    const key =
      kind === 'unknown' ? undefined : topic.followUps?.[kind]

    if (key) return replyText(key)

    if (kind === 'technology' && topic.stack) {
      return replyText('assistant.followUp.projectTechnology', {
        stack: topic.stack
      })
    }

    return replyText(
      kind === 'interest'
        ? 'assistant.followUp.interestUnknown'
        : 'assistant.followUp.detailUnknown'
    )
  }

  // Entfernt automatische Altersangaben aus Projektbeschreibungen.
  // Das Erstellungsdatum bleibt erhalten.
  // Ohne diese Funktion: Automatische Altersangaben könnten in Projektantworten stehen bleiben.
  function withoutProjectAge(text: string): string {
    return text
      .replace(
        /\s+und ist somit etwa \d+ Jahr(?:e)? und \d+ Monat(?:e)? alt\.?/gi,
        '.'
      )
      .replace(
        /\s+und ist somit etwa \d+ (?:Jahr(?:e)?|Monat(?:e)?) alt\.?/gi,
        '.'
      )
      .replace(
        /\s+and is (?:therefore |thus )?(?:about |approximately )?\d+ years?(?: and \d+ months?)? old\.?/gi,
        '.'
      )
      .replace(
        /\s+и (?:поэтому |таким образом )?(?:ему |ей )?(?:около |примерно )?\d+ (?:год|года|лет)(?: и \d+ месяц(?:а|ев)?)?\.?/giu,
        '.'
      )
      .replace(/\.{2,}/g, '.')
  }

  // Baut aus den gefundenen Themen die sichtbaren Antworten mit Überschrift, Text und Links.
  const answers = computed(() =>
    currentTopics.value.map(topic => {
      const titleKey = topic.replyTitleKey ?? topic.titleKey

      const text = topic.project
          ? withoutProjectAge(
              followUp.value
                ? followUpText(topic, followUp.value)
                : replyText(topic.answerKey)
            )
          : followUp.value
            ? followUpText(topic, followUp.value)
            : replyText(topic.answerKey)

      return {
        title: titleKey ? replyText(titleKey) : undefined,
        stack: followUp.value ? undefined : topic.stack,
        detailsPath: followUp.value && topic.project ? undefined : topic.detailsPath,
        detailsLabel: replyText(
          topic.detailsLabelKey ?? 'assistant.detailsLink'
        ),
        detailsNewTab: topic.detailsNewTab,
        project: topic.project,
        demoUrl:
          topic.project && 'demoUrl' in topic.project
            ? topic.project.demoUrl
            : undefined,
        text
      }
    })
  )

  // Schließt Pixel beim normalen Öffnen eines Links und meldet Projektlinks an die übergeordnete Seite.
  // Ohne diese Funktion: Projektlinks würden die Hauptseite über das Öffnen des Projekts nicht informieren.
  function openAnswerLink(
    event: MouseEvent,
    projectId?: string
  ) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) return

    const link = event.currentTarget

    if (
      link instanceof HTMLAnchorElement &&
      link.target === '_blank'
    ) return

    assistantDialog.value?.close()

    if (projectId) {
      emit('openProject', event, projectId)
    }
  }

  // Zeigt den Beginn der aktuellen Frage und lässt lange Antworten ab ihrem Anfang lesbar.
  // Ohne diese Funktion: Lange Antworten könnten außerhalb des sichtbaren Bereichs beginnen.
  function scrollToCurrentQuestion(sequence: number) {
    void nextTick(() => {
      const scroll = assistantScroll.value
      const question = questionTurn.value
      if (sequence !== questionSequence || !replyExpanded.value || contactOpen.value || !assistantDialog.value?.open || !scroll || !question) return

      scroll.scrollTop += question.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 4
    })
  }

  // Speichert die aktuelle Frage mit der verfügbaren Antwort.
  // Ohne diese Funktion: Die aktuelle Antwort würde an dieser Stelle nicht im Verlauf gespeichert.
  function saveCurrentReply(question: string) {
// Für die Historie brauchen wir genau den Text, den Pixel gerade anzeigen kann.
    let answer = ''

    if (aiReply.value) {
      answer = aiReply.value

    } else if (employerFaqReply.value) {
      answer = employerFaqReply.value

    } else if (answers.value.length > 0) {
      answer = answers.value
        .map(item => item.text)
        .join('\n\n')

    } else {
      answer = replyText(
        projectReference.test(question)
          ? 'assistant.whichProject'
          : 'assistant.fallbackAnswer'
      )
    }

    void saveChatHistory(question, answer)
  }

  // Sendet Frage, Themenkennungen und Sprache an /api/pixel-chat.
  // Der Server holt dazu die hinterlegten Fakten und ruft Cloudflare Workers AI auf.
  // Ohne diese Funktion: Pixel könnte keine neue Antwort vom Sprachmodell abrufen.
  async function requestPilotAnswer(
    question: string,
    topics: string[],
    sequence: number
  ) {
// Mit diesem Controller können wir die Anfrage abbrechen, wenn eine neue Frage kommt.
    const request = new AbortController()
    aiRequest = request
    aiPending.value = true

// Nach zwölf Sekunden brechen wir die Anfrage ab, damit der Chat nicht endlos lädt.
    const timeout = window.setTimeout(() => request.abort(), 12000)
    const cancelled = new Promise<null>(resolve => {
      request.signal.addEventListener('abort', () => resolve(null), { once: true })
    })

    try {
// Wir warten auf die Antwort oder auf den Abbruch. Das zuerst eintretende Ereignis entscheidet.
      const response = await Promise.race([
        fetch('/api/pixel-chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            question,
            topics,
            language: answerLanguage.value
          }),
          signal: request.signal
        }).then(response => response.ok ? response.json() : null),
        cancelled
      ])

// Eine verspätete Antwort darf eine neuere Frage nicht überschreiben.
      if (disposed || sequence !== questionSequence || request.signal.aborted) return

      const answer = response?.answer
      if (typeof answer === 'string') {
        aiReply.value = (topics.some(topic => topic.startsWith('assistant.projectReplies.'))
          ? withoutProjectAge(answer)
          : answer).trim()
      }
    } catch {
      // Die vorbereitete lokale Antwort wird nach dem Ladezustand angezeigt.
    } finally {
      window.clearTimeout(timeout)

      if (!disposed && sequence === questionSequence) {
        aiRequest = undefined
        aiPending.value = false
        scrollToCurrentQuestion(sequence)
        saveCurrentReply(question)
      }
    }
  }

  // Öffnet oder schließt die aktuelle Antwort.
  // Ohne diese Funktion: Der Besucher könnte die Antwort hier nicht ein- oder ausklappen.
  function toggleCurrentReply() {
    replyExpanded.value = !replyExpanded.value
    if (replyExpanded.value) scrollToCurrentQuestion(questionSequence)
  }

  // Schließt die Antwort beim Klick außerhalb des Inhalts.
  // Ohne diese Funktion: Die Antwort bliebe beim entsprechenden Klick geöffnet.
  function collapseReplyOnClick(event: MouseEvent) {
    const target = event.target
    if (
      !(target instanceof Element) ||
      !target.closest('.assistant-reply') ||
      target.closest('a, button') ||
      window.getSelection()?.isCollapsed === false
    ) return

    replyExpanded.value = false
  }

  // Öffnet oder schließt eine vorgeschlagene Frage.
  // Ohne diese Funktion: Die vorgeschlagene Frage würde hier nicht geöffnet oder geschlossen.
  function toggleSuggestedQuestion(question: string, portfolioExample: boolean) {
    if (submittedQuestion.value === question) {
      toggleCurrentReply()
      return
    }

    sendAssistantQuestion(question, { portfolioExample })
  }

  // Beantwortet eine auf dem Desktop ausgewählte Beispielfrage.
  // Ohne diese Funktion: Die Desktop-Auswahl würde die Beispielfrage nicht direkt öffnen.
  async function selectDesktopExample(question: string, portfolioExample: boolean) {
    showExampleList.value = false
    toggleSuggestedQuestion(question, portfolioExample)
    await nextTick()
    questionTurn.value?.focus({ preventScroll: true })
  }

  // Öffnet die Liste der Beispielfragen erneut.
  // Ohne diese Funktion: Die geschlossene Liste der Beispiele würde hier nicht wieder erscheinen.
  async function reopenDesktopExamples() {
    showExampleList.value = true
    await nextTick()
    examplePanel.value?.scrollIntoView({ block: 'nearest' })
    examplePanel.value?.querySelector('button')?.focus({ preventScroll: true })
  }

  // Beendet laufende Anfragen und setzt die Antwortanzeige zurück.
  // Ohne diese Funktion: Alte Antworten und laufende Anfragen könnten die nächste Frage beeinflussen.
  function resetReply() {
    // Bei einer neuen Frage die vorbereitete Antwort der laufenden Anfrage sichern.
    if (aiPending.value) saveCurrentReply(submittedQuestion.value)
    const sequence = ++questionSequence
    aiRequest?.abort()
    aiRequest = undefined

    aiPending.value = false
    aiReply.value = ''
    employerFaqReply.value = null
    employerFaqLinksToPortfolio.value = false
    employerFaqDemoUrl.value = null
    return sequence
  }

  // Schließt geöffnete Kategorien der Beispielfragen.
  // Ohne diese Funktion: Geöffnete Beispielkategorien könnten neben der eigenen Frage stehen bleiben.
  function closeOpenExamples() {
    const openCategory = assistantScroll.value?.querySelector<HTMLDetailsElement>(
      '.assistant-suggestion-category[open]'
    )
    if (openCategory) openCategory.open = false
    openedCategory.value = null
  }

  // Hauptablauf für eigene Fragen und Vorschlagsbuttons.
  // Ohne diese Funktion: Eine abgeschickte Frage würde keine Antwortsuche starten.
  function sendAssistantQuestion(
    input: string,
    { portfolioExample = false, ownQuestion = false } = {}
  ) {
// Leerzeichen am Anfang und Ende entfernen, bevor wir die Frage prüfen.
    const question = input.trim()

// Leere und zu lange Fragen werden nicht gesendet.
    if (!question || question.length > 500) return

    if (ownQuestion) closeOpenExamples()
// Alte Antworten zurücksetzen und der neuen Frage eine laufende Nummer geben.
    const sequence = resetReply()

    submittedQuestion.value = question
    replyExpanded.value = true
    assistantQuestion.value = ''
    scrollToCurrentQuestion(sequence)

// Zuerst eine vorbereitete Antwort suchen. Sie steht auch bei einem KI-Ausfall zur Verfügung.
    prepareLocalReply(question, portfolioExample)

// Nur bei aktiviertem KI-Modus zusätzlich den Server fragen.
    if (aiPilotEnabled) {
// Nur bekannte Themenkennungen senden. Der Server lädt die passenden Fakten selbst.
      const topics = currentTopics.value
        .map(topic => topic.answerKey)
        .filter(key => aiSourceTopics.has(key) ||
          /^assistant\.(projectReplies|educationReplies|experienceReplies)\./.test(key))
        .slice(0, 5)
      void requestPilotAnswer(question, topics, sequence)
    } else {
      saveCurrentReply(question)
    }
  }

  // Sucht passende lokale Antworten und behandelt Rückverweise.
  // Ohne diese Funktion: Pixel hätte keine vorbereitete Antwort als Grundlage oder Ausweichmöglichkeit.
  function prepareLocalReply(question: string, portfolioExample: boolean) {
// Die Stichwortsuche liefert mögliche Themen für diese Frage.
    const matches = findKnowledgeTopics(question)
    const cvTopic = matches.find(topic => topic.detailsPath === cvPath)

    if (cvTopic) {
      currentTopics.value = [cvTopic]
      lastTopic.value = null
      followUp.value = null
      return
    }

    // Zuerst in den FAQ der erkannten Sprache suchen. Ohne Sprachhinweis gilt die Website-Sprache.
// Die vorbereiteten Arbeitgeberfragen haben Vorrang bei passenden Treffern.
    const employerAnswer = findEmployerFaqAnswer(question, answerLanguage.value, lastTopic.value?.answerKey)

    if (employerAnswer) {
      employerFaqReply.value = employerAnswer
      const faqTopics = matches
      employerFaqLinksToPortfolio.value = portfolioExample || faqTopics.some(isPortfolioTopic)
      if (faqTopics.some(topic => topic.project?.id === 'uno-web')) {
        employerFaqDemoUrl.value = unoWebDemoUrl
      }
      const [faqTopic] = faqTopics
      const projectTopic = faqTopics.length === 1 && faqTopic?.project ? faqTopic : null
      const skillTopic = isSkillFollowUp(question) && lastTopic.value?.answerKey === javascriptTopicKey
        ? lastTopic.value
        : null
      const replyTopic = projectTopic ?? skillTopic
      currentTopics.value = replyTopic ? [replyTopic] : []
      followUp.value = null
      if (!isSkillFollowUp(question)) {
        lastTopic.value = faqTopics.length === 1 && faqTopic?.answerKey === javascriptTopicKey
          ? faqTopic
          : projectTopic
      }
      return
    }

    if (isSkillFollowUp(question)) {
      currentTopics.value = []
      followUp.value = null
      employerFaqReply.value = replyText('assistant.incompleteQuestionAnswer')
      return
    }

// Wörter wie „dieses Projekt“ beziehen sich häufig auf die vorherige Antwort.
    const refersToProject = projectReference.test(question)

    // Wörter wie „dort“ oder „dabei“ können sich auf das zuletzt erkannte Thema beziehen.
    const refersBack =
      refersToProject ||
      /(?<!\p{L})(dort|dabei|there|там)(?!\p{L})/iu.test(question)

// Das letzte Thema hilft nur, wenn es zur neuen Frage passt.
    const previous = lastTopic.value
    const canReusePreviousTopic = previous && (!refersToProject || previous.project)

    if (refersBack && !canReusePreviousTopic && matches.every(topic => topic.overview)) {
      currentTopics.value = []
      lastTopic.value = null
      followUp.value = null
      employerFaqReply.value = replyText('assistant.whichProject')
      return
    }

    // Das vorherige Thema nur übernehmen, wenn kein neues konkretes Thema dagegen spricht.
    if (
      refersBack &&
      previous &&
      canReusePreviousTopic &&
      matches.every(
        topic =>
          topic.overview ||
          topic.answerKey === previous.answerKey
      )
    ) {
      currentTopics.value = [previous]

      const kinds = Object.keys(
        followUpPhrases
      ) as FollowUpKind[]

      followUp.value =
        kinds.find(kind =>
          followUpPhrases[kind].test(question)
        ) ?? 'unknown'
    } else {
      followUp.value = null

      currentTopics.value =
        refersToProject &&
        matches.every(topic => topic.overview)
          ? []
          : matches

      const [topic] = currentTopics.value

      lastTopic.value =
        currentTopics.value.length === 1 &&
        topic &&
        !topic.overview
          ? topic
          : null
    }
  }

  return {
    t,
    assistantDialog,
    assistantScroll,
    questionTurn,
    assistantQuestion,
    submittedQuestion,
    replyExpanded,
    employerFaqReply,
    employerFaqDemoUrl,
    aiReply,
    aiPending,
    historyEnabled,
    historyContainer,
    contactOpen,
    contactTrigger,
    contactBack,
    contactEmail,
    contactMessage,
    contactWebsite,
    contactState,
    turnstileSiteKey,
    turnstileContainer,
    turnstileToken,
    turnstileFailed,
    showContact,
    returnToChat,
    sendContactMessage,
    projectReference,
    answerProject,
    answerIncludesCv,
    answerPortfolioLink,
    suggestionCategories,
    suggestedCategories,
    showExampleList,
    examplePanel,
    openedExamples,
    updateOpenedCategory,
    answerLanguage,
    replyText,
    answers,
    openAnswerLink,
    toggleCurrentReply,
    collapseReplyOnClick,
    toggleSuggestedQuestion,
    selectDesktopExample,
    reopenDesktopExamples,
    sendAssistantQuestion
  }
}
