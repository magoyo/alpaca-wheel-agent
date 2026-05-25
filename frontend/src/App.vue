<template>
  <v-app>
    <v-navigation-drawer v-model="drawer" :rail="rail" permanent color="surface">
      <v-list-item
        prepend-icon="mdi-chart-line"
        title="Wheel Agent"
        nav
        class="py-4"
      >
        <template #append>
          <v-btn :icon="rail ? 'mdi-chevron-right' : 'mdi-chevron-left'" variant="text" @click="rail = !rail" />
        </template>
      </v-list-item>

      <v-divider />

      <v-list density="compact" nav>
        <v-list-item
          v-for="item in navItems"
          :key="item.path"
          :prepend-icon="item.icon"
          :title="item.title"
          :to="item.path"
          :value="item.path"
          color="primary"
          rounded="lg"
        />
      </v-list>

      <template #append>
        <v-divider />
        <div class="pa-3">
          <v-chip
            :color="envColor"
            size="small"
            class="mb-2"
            style="width: 100%;"
            prepend-icon="mdi-circle"
          >
            {{ rail ? '' : currentEnv.toUpperCase() }}
          </v-chip>
          <v-chip
            :color="marketOpen ? 'profit' : 'warning'"
            size="small"
            style="width: 100%;"
            prepend-icon="mdi-clock-outline"
          >
            {{ rail ? '' : (marketOpen ? 'Market Open' : 'Market Closed') }}
          </v-chip>
        </div>
      </template>
    </v-navigation-drawer>

    <v-app-bar elevation="0" border="b" color="surface">
      <v-app-bar-title>
        <span class="text-primary font-weight-bold">{{ currentPageTitle }}</span>
      </v-app-bar-title>
      <template #append>
        <v-chip
          v-if="portfolioValue"
          color="primary"
          variant="tonal"
          class="mr-2"
          prepend-icon="mdi-cash-multiple"
        >
          {{ formatCurrency(portfolioValue) }}
        </v-chip>
        <v-btn icon="mdi-refresh" variant="text" @click="refresh" :loading="refreshing" />
      </template>
    </v-app-bar>

    <v-main style="background: #0F1120;">
      <router-view />
    </v-main>

    <v-snackbar v-model="snackbar.show" :color="snackbar.color" timeout="4000" location="bottom right">
      {{ snackbar.message }}
    </v-snackbar>
  </v-app>
</template>

<script setup>
import { ref, computed } from 'vue'
import { useRoute } from 'vue-router'
import { useAppStore } from '@/stores/appStore'
import { storeToRefs } from 'pinia'

const route = useRoute()
const appStore = useAppStore()
const { portfolioValue, marketOpen, currentEnv, snackbar, refreshing } = storeToRefs(appStore)

const drawer = ref(true)
const rail = ref(false)

const navItems = [
  { title: 'Dashboard', path: '/dashboard', icon: 'mdi-view-dashboard' },
  { title: 'Positions', path: '/positions', icon: 'mdi-chart-box' },
  { title: 'Options', path: '/options', icon: 'mdi-swap-horizontal' },
  { title: 'Tax Log', path: '/tax', icon: 'mdi-receipt-text' },
  { title: 'Decision Log', path: '/decisions', icon: 'mdi-brain' },
    { title: 'Watchlist', path: '/watchlist', icon: 'mdi-eye' },
  { title: 'Settings', path: '/settings', icon: 'mdi-cog' },
]

const currentPageTitle = computed(() => {
  const item = navItems.find(n => n.path === route.path)
  return item?.title || 'Wheel Agent'
})

const envColor = computed(() => currentEnv.value === 'paper' ? 'warning' : 'profit')

const formatCurrency = (val) => {
  if (!val) return ''
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0 }).format(val)
}

const refresh = () => appStore.refreshAll()
</script>
