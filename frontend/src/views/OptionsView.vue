<template>
  <v-container fluid class="pa-6">
    <v-row class="mb-6">
      <v-col cols="12">
        <v-alert type="info" variant="tonal" icon="mdi-information" density="compact">
          The agent checks all open short options daily and acts automatically on these rules:
          <strong>50% profit close</strong> · <strong>100% loss stop</strong> · <strong>21-DTE roll/close</strong> · <strong>Dividend trap protection</strong>
        </v-alert>
      </v-col>
    </v-row>

    <!-- Rule Summary Cards -->
    <v-row class="mb-6">
      <v-col cols="12" sm="6" lg="3">
        <v-card color="surface" variant="tonal">
          <v-card-text class="text-center pa-4">
            <v-icon color="profit" size="32" class="mb-2">mdi-check-circle</v-icon>
            <div class="text-h6 font-weight-bold text-profit">50% Profit</div>
            <div class="text-caption text-medium-emphasis">Buy to close when mark ≤ 50% of credit received</div>
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="12" sm="6" lg="3">
        <v-card color="surface" variant="tonal">
          <v-card-text class="text-center pa-4">
            <v-icon color="loss" size="32" class="mb-2">mdi-close-circle</v-icon>
            <div class="text-h6 font-weight-bold text-loss">100% Loss Stop</div>
            <div class="text-caption text-medium-emphasis">Close when mark ≥ 2× original credit (calls only; CSPs may accept assignment)</div>
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="12" sm="6" lg="3">
        <v-card color="surface" variant="tonal">
          <v-card-text class="text-center pa-4">
            <v-icon color="warning" size="32" class="mb-2">mdi-clock-alert</v-icon>
            <div class="text-h6 font-weight-bold text-warning">21-DTE Rule</div>
            <div class="text-caption text-medium-emphasis">Evaluate roll or close at 21 days to expiration</div>
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="12" sm="6" lg="3">
        <v-card color="surface" variant="tonal">
          <v-card-text class="text-center pa-4">
            <v-icon color="secondary" size="32" class="mb-2">mdi-cash-plus</v-icon>
            <div class="text-h6 font-weight-bold" style="color: rgb(var(--v-theme-secondary))">Div Trap</div>
            <div class="text-caption text-medium-emphasis">Close short calls before ex-div if dividend > time value</div>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <!-- Open Options Table -->
    <v-card>
      <v-card-title class="d-flex align-center pa-4">
        <v-icon color="secondary" class="mr-2">mdi-swap-horizontal</v-icon>
        Open Short Options — Live Monitor
        <v-spacer />
        <v-btn variant="text" size="small" prepend-icon="mdi-refresh" @click="load" :loading="loading">Refresh</v-btn>
      </v-card-title>
      <v-divider />

      <div v-if="openOptions.length">
        <v-expansion-panels variant="accordion">
          <v-expansion-panel v-for="opt in openOptions" :key="opt.id">
            <v-expansion-panel-title>
              <div class="d-flex align-center gap-3 w-100 flex-wrap">
                <span class="font-weight-bold text-secondary" style="min-width: 60px">{{ opt.underlying_symbol }}</span>
                <v-chip size="x-small" :color="opt.option_type === 'call' ? 'info' : 'warning'" variant="tonal">{{ opt.option_type?.toUpperCase() }}</v-chip>
                <span class="text-body-2">${{ opt.strike }} exp {{ opt.expiration }}</span>
                <v-chip size="x-small" :color="dteColor(computeDTE(opt.expiration))" variant="tonal">{{ computeDTE(opt.expiration) }} DTE</v-chip>
                <v-chip size="x-small" :color="stageColor(opt.wheel_stage)" variant="tonal">{{ opt.wheel_stage }}</v-chip>
                <v-spacer />
                <v-icon v-if="computeDTE(opt.expiration) <= 21" color="warning" size="18" class="mr-1">mdi-alert</v-icon>
                <span class="text-caption">Credit: ${{ opt.original_credit?.toFixed(2) }}</span>
              </div>
            </v-expansion-panel-title>
            <v-expansion-panel-text>
              <v-row>
                <v-col cols="12" md="6">
                  <v-list density="compact">
                    <v-list-item title="Original Credit Received">
                      <template #append><span class="text-profit">${{ opt.original_credit?.toFixed(2) }}</span></template>
                    </v-list-item>
                    <v-list-item title="50% Profit Target (BTC)">
                      <template #append><span class="text-profit">${{ opt.target_close_price?.toFixed(2) }}</span></template>
                    </v-list-item>
                    <v-list-item title="100% Loss Stop (BTC)">
                      <template #append><span class="text-loss">${{ opt.stop_price?.toFixed(2) }}</span></template>
                    </v-list-item>
                    <v-list-item title="DTE at Open">
                      <template #append>{{ opt.dte_at_open || '—' }} days</template>
                    </v-list-item>
                    <v-list-item title="Current DTE">
                      <template #append>
                        <v-chip size="x-small" :color="dteColor(computeDTE(opt.expiration))" variant="tonal">{{ computeDTE(opt.expiration) }} days</v-chip>
                      </template>
                    </v-list-item>
                  </v-list>
                </v-col>
                <v-col cols="12" md="6">
                  <v-alert v-if="computeDTE(opt.expiration) <= 21" type="warning" variant="tonal" density="compact" class="mb-3">
                    ⚠️ Inside 21-DTE gamma window. The agent will evaluate rolling or closing at next run.
                  </v-alert>
                  <v-alert v-if="opt.ex_div_date" type="info" variant="tonal" density="compact" class="mb-3">
                    Ex-dividend: {{ opt.ex_div_date }} (${{ opt.dividend_amount?.toFixed(2) }})
                    — agent monitors for early exercise risk.
                  </v-alert>
                  <v-alert v-if="opt.wheel_stage === 'csp'" type="success" variant="tonal" density="compact">
                    If assigned on this CSP: shares acquired at ${{ opt.strike }} become cost basis.
                    Agent will immediately write a covered call (next wheel step).
                  </v-alert>
                </v-col>
              </v-row>
            </v-expansion-panel-text>
          </v-expansion-panel>
        </v-expansion-panels>
      </div>
      <div v-else class="pa-8 text-center text-medium-emphasis">
        <v-icon size="48" color="secondary" class="mb-3">mdi-swap-horizontal</v-icon>
        <div>No open short option positions yet.</div>
        <div class="text-caption mt-2">The agent will open positions once it has run and selected securities.</div>
      </div>
    </v-card>
  </v-container>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { differenceInCalendarDays, parseISO } from 'date-fns'
import axios from 'axios'
const api = axios.create({ baseURL: '/api' })
const openOptions = ref([])
const loading = ref(false)
const computeDTE = exp => exp ? differenceInCalendarDays(parseISO(exp), new Date()) : null
const dteColor = d => d <= 21 ? 'loss' : d <= 30 ? 'warning' : 'profit'
const stageColor = s => ({csp:'warning',cc:'info',buy_write:'secondary',pmcc_leap:'primary'}[s]||'surface')
async function load() {
  loading.value = true
  try {
    const { data } = await api.get('/positions')
    openOptions.value = data.openOptions||[]
  } catch(e) {} finally { loading.value = false }
}
onMounted(load)
</script>
<style scoped>
.text-profit{color:rgb(var(--v-theme-profit))}.text-loss{color:rgb(var(--v-theme-loss))}.text-warning{color:rgb(var(--v-theme-warning))}
</style>
