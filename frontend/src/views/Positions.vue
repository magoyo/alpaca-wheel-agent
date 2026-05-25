<template>
  <v-container fluid class="pa-6">
    <v-row class="mb-4">
      <v-col cols="6" md="3"><StatCard title="Positions Value" :value="formatCurrency(totalValue)" icon="mdi-chart-box" color="primary" subtitle="Stocks + Options" /></v-col>
      <v-col cols="6" md="3"><StatCard title="Unrealized P&L" :value="formatCurrency(totalPnl)" :value-color="totalPnl >= 0 ? 'profit' : 'loss'" icon="mdi-trending-up" :color="totalPnl >= 0 ? 'profit' : 'loss'" subtitle="Open positions" /></v-col>
      <v-col cols="6" md="3"><StatCard title="Stock Positions" :value="String(stockPositions.length)" icon="mdi-bank" color="info" subtitle="Equity holdings" /></v-col>
      <v-col cols="6" md="3"><StatCard title="Open Options" :value="String(openOptions.length)" icon="mdi-swap-horizontal" color="secondary" subtitle="Short contracts" /></v-col>
    </v-row>

    <v-row class="mb-4">
      <v-col cols="12">
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="primary" class="mr-2">mdi-bank</v-icon>Stock / ETF Positions
            <v-spacer /><v-chip size="small" color="primary" variant="tonal">{{ stockPositions.length }}</v-chip>
          </v-card-title>
          <v-divider />
          <v-table v-if="stockPositions.length" density="comfortable">
            <thead><tr><th>Symbol</th><th>Qty</th><th>Avg Cost</th><th>Current</th><th>Market Value</th><th>Unrealized P&L</th><th>LT Status</th><th>Wheel Stage</th></tr></thead>
            <tbody>
              <tr v-for="pos in stockPositions" :key="pos.symbol">
                <td><span class="font-weight-bold text-primary">{{ pos.symbol }}</span></td>
                <td>{{ pos.qty }}</td>
                <td>{{ formatCurrency(pos.avg_entry_price) }}</td>
                <td>{{ formatCurrency(pos.current_price) }}</td>
                <td>{{ formatCurrency(pos.market_value) }}</td>
                <td><span :class="pos.unrealized_pl >= 0 ? 'text-profit' : 'text-loss'">{{ formatCurrency(pos.unrealized_pl) }} ({{ (parseFloat(pos.unrealized_plpc||0)*100).toFixed(1) }}%)</span></td>
                <td><v-chip size="x-small" :color="pos.isLongTermEligible ? 'profit' : 'warning'" variant="tonal">{{ pos.isLongTermEligible ? 'LT ✓' : `ST` }}</v-chip></td>
                <td><v-chip size="x-small" :color="stageColor(pos.wheelStage)" variant="tonal">{{ pos.wheelStage || 'naked' }}</v-chip></td>
              </tr>
            </tbody>
          </v-table>
          <div v-else class="pa-8 text-center text-medium-emphasis"><v-icon size="48" color="primary" class="mb-3">mdi-bank-outline</v-icon><div>No stock positions yet.</div></div>
        </v-card>
      </v-col>
    </v-row>

    <v-row class="mb-4">
      <v-col cols="12">
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="secondary" class="mr-2">mdi-swap-horizontal</v-icon>Open Short Options
            <v-spacer /><v-chip size="small" :color="urgentCount > 0 ? 'warning' : 'secondary'" variant="tonal">{{ openOptions.length }} open{{ urgentCount > 0 ? ` · ${urgentCount} urgent` : '' }}</v-chip>
          </v-card-title>
          <v-divider />
          <v-table v-if="openOptions.length" density="comfortable">
            <thead><tr><th>Underlying</th><th>Type</th><th>Strike</th><th>Expiry</th><th>DTE</th><th>Original Credit</th><th>50% Target</th><th>Stop</th><th>Stage</th></tr></thead>
            <tbody>
              <tr v-for="opt in openOptions" :key="opt.id">
                <td><span class="font-weight-bold text-secondary">{{ opt.underlying_symbol }}</span></td>
                <td><v-chip size="x-small" :color="opt.option_type === 'call' ? 'info' : 'warning'" variant="tonal">{{ opt.option_type?.toUpperCase() }}</v-chip></td>
                <td>${{ opt.strike }}</td>
                <td>{{ opt.expiration }}</td>
                <td><v-chip size="x-small" :color="computeDTE(opt.expiration) <= 21 ? 'loss' : computeDTE(opt.expiration) <= 30 ? 'warning' : 'profit'" variant="tonal">{{ computeDTE(opt.expiration) }}d</v-chip></td>
                <td class="text-profit">${{ opt.original_credit?.toFixed(2) }}</td>
                <td>${{ opt.target_close_price?.toFixed(2) }}</td>
                <td class="text-loss">${{ opt.stop_price?.toFixed(2) }}</td>
                <td><v-chip size="x-small" :color="stageColor(opt.wheel_stage)" variant="tonal">{{ opt.wheel_stage || '—' }}</v-chip></td>
              </tr>
            </tbody>
          </v-table>
          <div v-else class="pa-8 text-center text-medium-emphasis"><v-icon size="48" color="secondary" class="mb-3">mdi-swap-horizontal</v-icon><div>No open option positions yet.</div></div>
        </v-card>
      </v-col>
    </v-row>

    <v-row>
      <v-col cols="12">
        <v-card>
          <v-card-title class="d-flex align-center pa-4"><v-icon color="info" class="mr-2">mdi-refresh</v-icon>Active Wheel Cycles</v-card-title>
          <v-divider />
          <v-card-text v-if="wheelCycles.length">
            <v-row>
              <v-col v-for="cycle in wheelCycles" :key="cycle.id" cols="12" md="6" lg="4">
                <v-card variant="tonal" color="surface">
                  <v-card-title><span class="text-primary font-weight-bold">{{ cycle.symbol }}</span><v-spacer /><v-chip size="x-small" color="info" variant="tonal">Active</v-chip></v-card-title>
                  <v-card-text class="text-caption">
                    <div>Started: {{ cycle.cycle_start }}</div>
                    <div v-if="cycle.csp_strike">CSP: ${{ cycle.csp_strike }} @ ${{ cycle.csp_premium?.toFixed(2) }} credit</div>
                    <div v-if="cycle.cc_strike">CC: ${{ cycle.cc_strike }} @ ${{ cycle.cc_premium?.toFixed(2) }} credit</div>
                    <div class="text-profit font-weight-bold mt-2">Total Premium: ${{ ((cycle.csp_premium||0)+(cycle.cc_premium||0)).toFixed(2) }}</div>
                  </v-card-text>
                </v-card>
              </v-col>
            </v-row>
          </v-card-text>
          <div v-else class="pa-6 text-center text-medium-emphasis">No active wheel cycles yet.</div>
        </v-card>
      </v-col>
    </v-row>
  </v-container>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { differenceInCalendarDays, parseISO } from 'date-fns'
import axios from 'axios'
import StatCard from '@/components/StatCard.vue'

const api = axios.create({ baseURL: '/api' })
const stockPositions = ref([])
const openOptions = ref([])
const wheelCycles = ref([])

const totalValue = computed(() => stockPositions.value.reduce((s,p) => s + parseFloat(p.market_value||0), 0))
const totalPnl = computed(() => stockPositions.value.reduce((s,p) => s + parseFloat(p.unrealized_pl||0), 0))
const urgentCount = computed(() => openOptions.value.filter(o => computeDTE(o.expiration) <= 21).length)

const formatCurrency = v => v != null ? new Intl.NumberFormat('en-US', { style:'currency', currency:'USD' }).format(v) : '—'
const computeDTE = exp => exp ? differenceInCalendarDays(parseISO(exp), new Date()) : null
const stageColor = s => ({csp:'warning',cc:'info',buy_write:'secondary',pmcc_leap:'primary',naked_stock:'surface'}[s]||'surface')

async function load() {
  try {
    const { data } = await api.get('/positions')
    stockPositions.value = (data.positions||[]).filter(p => p.asset_class !== 'us_option')
    openOptions.value = data.openOptions||[]
    const { data: cycles } = await api.get('/cycles')
    wheelCycles.value = cycles||[]
  } catch(e) { console.error(e) }
}
onMounted(load)
</script>
<style scoped>
.text-profit{color:rgb(var(--v-theme-profit))}.text-loss{color:rgb(var(--v-theme-loss))}
</style>
