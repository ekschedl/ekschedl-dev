<!-- Wiederverwendbare Kontakt-Schaltfläche. Öffnet das E-Mail-Programm mit der Kontaktadresse. -->
<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
// Öffnet das E-Mail-Programm mit der Kontaktadresse.
// Ohne diese Funktion: Das E-Mail-Programm würde über diesen Button nicht geöffnet.
function writeEmail() {
  const address = ['ek.schedl', 'gmail.com'].join('@')
  window.location.href = 'mailto:' + address
}
</script>

<template>
  <button type="button" @click="writeEmail">
    <slot>{{ t('email') }}</slot>
  </button>
</template>

<style scoped>
button {
  border: 0;
  cursor: pointer;
}
</style>
