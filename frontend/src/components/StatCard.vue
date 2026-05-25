<template>
  <v-card>
    <v-card-text class="pa-5">
      <div class="d-flex align-start justify-space-between">
        <div>
          <div class="text-caption text-medium-emphasis text-uppercase font-weight-bold mb-1">{{ title }}</div>
          <div
            class="text-h5 font-weight-bold"
            :style="valueColor ? `color: rgb(var(--v-theme-${valueColor}))` : ''"
          >
            {{ value || '—' }}
          </div>
          <div class="text-caption text-medium-emphasis mt-1">{{ subtitle }}</div>
        </div>
        <v-avatar :color="color" size="44" rounded="lg" variant="tonal">
          <v-icon :icon="icon" size="22" />
        </v-avatar>
      </div>
    </v-card-text>
  </v-card>
</template>

<script setup>
defineProps({
  title: String,
  value: String,
  subtitle: String,
  icon: String,
  color: { type: String, default: 'primary' },
  valueColor: String,
})
</script>
