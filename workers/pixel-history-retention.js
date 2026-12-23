// Datei: Löscht alte Chatverläufe beim geplanten Worker-Lauf.
// Der separate Worker erhält denselben D1-Bindungsnamen wie die Pages-Funktion.
export default {
  async scheduled(_event, env) {
    await env.DB.prepare(
      "DELETE FROM chat_history WHERE datetime(created_at) <= datetime('now', '-30 days')"
    ).run()
  }
}
