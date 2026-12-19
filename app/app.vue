<script setup lang="ts">
const HelpModal = defineAsyncComponent(() => import('~/components/HelpModal.vue'))
const store = useToteStore()
</script>

<template>
  <UApp :toaster="{ position: 'bottom-right', duration: 2200, progress: false }">
    <div role="status" aria-live="polite" aria-atomic="true" class="sr-only">
      {{ store.liveAnnouncement.value }}
    </div>
    <NuxtPage />
    <HelpModal v-if="store.helpOpen.value" />
  </UApp>
</template>
