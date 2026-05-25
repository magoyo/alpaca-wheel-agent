<template>
  <v-container fluid class="pa-6">

    <!-- Year Toggle -->
    <v-row class="mb-4">
      <v-col cols="12" class="d-flex align-center gap-4">
        <v-btn-toggle v-model="selectedYear" mandatory color="primary" rounded="lg">
          <v-btn :value="currentYear">{{ currentYear }} (Current)</v-btn>
          <v-btn :value="currentYear - 1">{{ currentYear - 1 }} (Prior)</v-btn>
        </v-btn-toggle>
      </v-col>
    </v-row>

    <!-- Summary Cards -->
    <v-row class="mb-6" v-if="summary">
      <v-col cols="6" md="3">
        <StatCard
          title="Net Short-Term"
          :value="formatCurrency(summary.netShortTerm)"
          :value-color="summary.netShortTerm >= 0 ? 'profit' : 'loss'"
          icon="mdi-trending-up"
          :color="summary.netShortTerm >= 0 ? 'profit' : 'loss'"
          subtitle="Ordinary income rates"
        />
      </v-col>
      <v-col cols="6" md="3">
        <StatCard
          title="Net Long-Term"
          :value="formatCurrency(summary.netLongTerm)"
          :value-color="summary.netLongTerm >= 0 ? 'profit' : 'loss'"
          icon="mdi-calendar-check"
          :color="summary.netLongTerm >= 0 ? 'profit' : 'loss'"
          subtitle="Preferential rates"
        />
      </v-col>
      <v-col cols="6" md="3">
        <StatCard
          title="Total Premium"
          :value="formatCurrency(summary.total_premium_income)"
          value-color="profit"
          icon="mdi-receipt"
          color="profit"
          subtitle="Options income (short-term)"
        />
      </v-col>
      <v-col cols="6" md="3">
        <StatCard
          title="Dividends"
          :value="formatCurrency(summary.total_dividends)"
          value-color="info"
          icon="mdi-cash-plus"
          color="info"
          :subtitle="`${formatCurrency(summary.qualified_dividends)} qualified`"
        />
      </v-col>
    </v-row>

    <!-- Detailed breakdown -->
    <v-row>
      <v-col cols="12" md="6">
        <v-card>
          <v-card-title class="pa-4">
            <v-icon color="primary" class="mr-2">mdi-table</v-icon>
            Tax Breakdown
          </v-card-title>
          <v-divider />
          <v-list v-if="summary">
            <v-list-item title="Short-Term Gains">
              <template #append><span class="text-profit">{{ formatCurrency(summary.short_term_gains) }}</span></template>
            </v-list-item>
            <v-list-item title="Short-Term Losses">
              <template #append><span class="text-loss">{{ formatCurrency(summary.short_term_losses) }}</span></template>
            </v-list-item>
            <v-divider />
            <v-list-item title="Long-Term Gains">
              <template #append><span class="text-profit">{{ formatCurrency(summary.long_term_gains) }}</span></template>
            </v-list-item>
            <v-list-item title="Long-Term Losses">
              <template #append><span class="text-loss">{{ formatCurrency(summary.long_term_losses) }}</span></template>
            </v-list-item>
            <v-divider />
            <v-list-item title="Premium Income">
              <template #append><span class="text-profit">{{ formatCurrency(summary.total_premium_income) }}</span></template>
            </v-list-item>
            <v-list-item title="Qualified Dividends">
              <template #append><span class="text-info">{{ formatCurrency(summary.qualified_dividends) }}</span></template>
            </v-list-item>
            <v-list-item title="Ordinary Dividends">
              <template #append><span class="text-info">{{ formatCurrency(summary.total_dividends - summary.qualified_dividends) }}</span></template>
            </v-list-item>
            <v-divider />
            <v-list-item title="Wash Sale Disallowed" subtitle="Losses disallowed due to wash sale rule">
              <template #append><span class="text-warning">{{ formatCurrency(summary.wash_sale_disallowed) }}</span></template>
            </v-list-item>
          </v-list>
          <div v-else class="pa-6 text-center text-medium-emphasis">No data for {{ selectedYear }}</div>
        </v-card>
      </v-col>

      <v-col cols="12" md="6">
        <v-card>
          <v-card-title class="pa-4">
            <v-icon color="secondary" class="mr-2">mdi-information</v-icon>
            Tax Notes
          </v-card-title>
          <v-divider />
          <v-card-text>
            <v-alert type="info" variant="tonal" class="mb-3" density="compact">
              <strong>Options Premium</strong> is always classified as short-term income,
              regardless of how long the contract was held.
            </v-alert>
            <v-alert type="info" variant="tonal" class="mb-3" density="compact">
              <strong>Assignment Cost Basis:</strong> When a CSP is assigned,
              the cost basis of acquired shares equals the strike price minus premium received.
            </v-alert>
            <v-alert type="warning" variant="tonal" class="mb-3" density="compact">
              <strong>Wash Sale Rule:</strong> Losses on a position closed and repurchased
              within 30 days are disallowed. The agent tracks this and avoids wash sales where possible.
            </v-alert>
            <v-alert type="success" variant="tonal" density="compact">
              <strong>Long-Term Strategy:</strong> The agent prioritizes holding shares acquired via
              assignment for 365+ days when the premium income from writing calls exceeds the cost of waiting
              for long-term treatment.
            </v-alert>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

  </v-container>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import { useAppStore } from '@/stores/appStore'
import StatCard from '@/components/StatCard.vue'

const appStore = useAppStore()
const { taxSummary } = storeToRefs(appStore)

const currentYear = new Date().getFullYear()
const selectedYear = ref(currentYear)

const summary = computed(() =>
  selectedYear.value === currentYear ? taxSummary.value.current : taxSummary.value.prior
)

const formatCurrency = (v) => {
  if (v == null) return '—'
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(v)
}

onMounted(() => appStore.fetchTaxSummary())
</script>

<style scoped>
.text-profit { color: rgb(var(--v-theme-profit)); }
.text-loss { color: rgb(var(--v-theme-loss)); }
.text-info { color: rgb(var(--v-theme-info)); }
.text-warning { color: rgb(var(--v-theme-warning)); }
</style>
