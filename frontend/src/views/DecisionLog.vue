<template>
  <v-container fluid class="pa-6">

    <!-- Agent Status Bar -->
    <v-row class="mb-4">
      <v-col cols="12" md="8">
        <v-card>
          <v-card-text class="d-flex align-center gap-4 flex-wrap pa-4">
            <div>
              <div class="text-caption text-medium-emphasis">Scheduler Status</div>
              <v-chip :color="schedulerStatus.active ? 'profit' : 'warning'" variant="tonal" size="small">
                {{ schedulerStatus.active ? '● Running' : '○ Stopped' }}
              </v-chip>
            </div>
            <div>
              <div class="text-caption text-medium-emphasis">Current Time (ET)</div>
              <span class="text-body-2">{{ schedulerStatus.currentTimeET }}</span>
            </div>
            <div>
              <div class="text-caption text-medium-emphasis">Environment</div>
              <v-chip size="x-small" :color="schedulerStatus.environment === 'paper' ? 'warning' : 'profit'" variant="tonal">
                {{ (schedulerStatus.environment || 'none').toUpperCase() }}
              </v-chip>
            </div>
            <div v-if="schedulerStatus.lastRun">
              <div class="text-caption text-medium-emphasis">Last Run</div>
              <span class="text-body-2">{{ schedulerStatus.lastRun.date }} — {{ schedulerStatus.lastRun.tradesExecuted }} trades</span>
            </div>
            <v-spacer />
            <v-btn color="secondary" variant="tonal" size="small" prepend-icon="mdi-play" :loading="running" @click="manualRun">
              Run Agent Now
            </v-btn>
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="12" md="4">
        <v-card>
          <v-card-text class="d-flex align-center justify-space-between pa-4">
            <div>
              <div class="text-caption text-medium-emphasis">Scheduler</div>
              <div class="text-body-2">Daily 10:15 AM ET (Mon–Fri)</div>
            </div>
            <div class="d-flex gap-2">
              <v-btn size="small" color="profit" variant="tonal" @click="startScheduler" :disabled="schedulerStatus.active">Start</v-btn>
              <v-btn size="small" color="warning" variant="tonal" @click="stopScheduler" :disabled="!schedulerStatus.active">Stop</v-btn>
            </div>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <!-- Decision Log -->
    <v-card>
      <v-card-title class="d-flex align-center pa-4">
        <v-icon color="secondary" class="mr-2">mdi-brain</v-icon>
        Agent Decision Log
        <v-spacer />
        <v-btn variant="text" size="small" prepend-icon="mdi-refresh" @click="loadDecisions" :loading="loading">Refresh</v-btn>
      </v-card-title>
      <v-divider />

      <div v-if="decisions.length">
        <v-expansion-panels variant="accordion">
          <v-expansion-panel v-for="cycle in decisions" :key="cycle.id">
            <v-expansion-panel-title>
              <div class="d-flex align-center gap-3 w-100 flex-wrap">
                <v-chip size="x-small" color="secondary" variant="tonal">{{ cycle.decision_date }}</v-chip>
                <span class="text-caption">{{ cycle.decision_time?.substring(11, 19) }} ET</span>
                <v-chip size="x-small" :color="cycle.trades_executed > 0 ? 'profit' : 'info'" variant="tonal">
                  {{ cycle.trades_executed }} executed
                </v-chip>
                <v-chip v-if="cycle.trades_skipped > 0" size="x-small" color="warning" variant="tonal">
                  {{ cycle.trades_skipped }} skipped
                </v-chip>
                <v-chip v-if="cycle.error" size="x-small" color="loss" variant="tonal">Error</v-chip>
                <v-spacer />
                <span class="text-caption text-medium-emphasis">Portfolio: {{ formatCurrency(cycle.portfolio_value) }}</span>
                <span class="text-caption text-medium-emphasis">{{ cycle.duration_ms ? `${(cycle.duration_ms/1000).toFixed(1)}s` : '' }}</span>
              </div>
            </v-expansion-panel-title>

            <v-expansion-panel-text>
              <v-alert v-if="cycle.error" type="error" variant="tonal" density="compact" class="mb-4">
                {{ cycle.error }}
              </v-alert>

              <div v-if="parseDecisions(cycle.decisions_json).length">
                <div
                  v-for="(d, i) in parseDecisions(cycle.decisions_json)"
                  :key="i"
                  class="decision-card mb-4"
                >
                  <!-- Decision Header -->
                  <div class="d-flex align-center gap-2 mb-3 flex-wrap">
                    <span class="text-h6 font-weight-bold text-primary">{{ d.symbol }}</span>
                    <v-chip size="small" :color="actionColor(d.action)" variant="tonal">{{ d.action }}</v-chip>
                    <v-chip size="small" color="secondary" variant="tonal">{{ d.strategy }}</v-chip>
                    <v-chip size="small" :color="priorityColor(d.priority)" variant="tonal">{{ d.priority }}</v-chip>
                    <v-chip v-if="!d.approved" size="small" color="warning" variant="outlined">Blocked by safety check</v-chip>
                    <v-spacer />
                    <span v-if="d.strike" class="text-caption">
                      ${{ d.strike }} strike · {{ d.expiration }} · {{ d.dte }} DTE
                    </span>
                    <span v-if="d.limitPrice" class="text-caption">
                      @ ${{ d.limitPrice?.toFixed(2) }} limit
                    </span>
                  </div>

                  <!-- Rationale Sections -->
                  <v-row dense>
                    <v-col cols="12" md="4">
                      <div class="rationale-box">
                        <div class="rationale-label">📊 Why This Trade</div>
                        <div class="text-body-2">{{ d.rationale || 'No rationale provided.' }}</div>
                      </div>
                    </v-col>
                    <v-col cols="12" md="4">
                      <div class="rationale-box">
                        <div class="rationale-label">⚖️ Why This Size</div>
                        <div class="text-body-2">{{ d.sizing_rationale || 'No sizing rationale provided.' }}</div>
                      </div>
                    </v-col>
                    <v-col cols="12" md="4">
                      <div class="rationale-box">
                        <div class="rationale-label">🧾 Tax Consideration</div>
                        <div class="text-body-2">{{ d.tax_rationale || 'No tax note provided.' }}</div>
                      </div>
                    </v-col>
                  </v-row>
                </div>
              </div>

              <div v-else class="text-medium-emphasis text-caption pa-2">
                No structured decisions recorded for this cycle.
              </div>
            </v-expansion-panel-text>
          </v-expansion-panel>
        </v-expansion-panels>

        <!-- Pagination -->
        <div class="d-flex justify-center pa-4">
          <v-pagination v-model="page" :length="totalPages" :total-visible="7" @update:model-value="loadDecisions" />
        </div>
      </div>

      <div v-else-if="!loading" class="pa-10 text-center text-medium-emphasis">
        <v-icon size="64" color="secondary" class="mb-4">mdi-brain</v-icon>
        <div class="text-h6 mb-2">No decisions yet</div>
        <div class="text-body-2 mb-4">
          The agent runs automatically at 10:15 AM ET on market days.<br>
          You can also trigger it manually using the button above (requires Alpaca credentials in Settings).
        </div>
        <v-btn color="secondary" variant="tonal" prepend-icon="mdi-play" @click="manualRun" :loading="running">
          Trigger First Run
        </v-btn>
      </div>

      <div v-else class="pa-8 text-center">
        <v-progress-circular indeterminate color="secondary" />
      </div>
    </v-card>

  </v-container>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import axios from 'axios'
import { useAppStore } from '@/stores/appStore'

const api = axios.create({ baseURL: '/api' })
const appStore = useAppStore()

const decisions = ref([])
const total = ref(0)
const page = ref(1)
const perPage = 15
const loading = ref(false)
const running = ref(false)
const schedulerStatus = ref({ active: false, currentTimeET: '', lastRun: null, environment: null })

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / perPage)))

const formatCurrency = v => v != null
  ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0 }).format(v) : '—'

const parseDecisions = json => { try { return JSON.parse(json) } catch { return [] } }

const actionColor = a => {
  if (!a) return 'secondary'
  if (a === 'hold') return 'info'
  if (a.includes('close') || a.includes('sell_stock')) return 'warning'
  if (a.includes('buy_to_close')) return 'profit'
  if (a.includes('open') || a.includes('buy')) return 'profit'
  return 'secondary'
}
const priorityColor = p => ({ urgent: 'loss', normal: 'info', opportunistic: 'secondary' }[p] || 'info')

async function loadDecisions() {
  loading.value = true
  try {
    const offset = (page.value - 1) * perPage
    const { data } = await api.get(`/agent/decisions?limit=${perPage}&offset=${offset}`)
    decisions.value = data.decisions || []
    total.value = data.total || 0
  } catch(e) { console.error(e) } finally { loading.value = false }
}

async function loadSchedulerStatus() {
  try {
    const { data } = await api.get('/agent/status')
    schedulerStatus.value = data
  } catch(e) {}
}

async function manualRun() {
  running.value = true
  try {
    const env = schedulerStatus.value.environment || 'paper'
    await api.post('/agent/run', { environment: env })
    appStore.notify('Agent run complete — refreshing decisions...', 'success')
    await loadDecisions()
    await appStore.refreshAll()
  } catch(e) {
    appStore.notify(`Agent run failed: ${e.response?.data?.error || e.message}`, 'error')
  } finally { running.value = false }
}

async function startScheduler() {
  await api.post('/agent/scheduler/start')
  await loadSchedulerStatus()
  appStore.notify('Scheduler started', 'success')
}

async function stopScheduler() {
  await api.post('/agent/scheduler/stop')
  await loadSchedulerStatus()
  appStore.notify('Scheduler stopped', 'warning')
}

onMounted(async () => {
  await Promise.all([loadDecisions(), loadSchedulerStatus()])
})
</script>

<style scoped>
.decision-card {
  background: rgba(255,255,255,0.03);
  border-radius: 12px;
  border-left: 3px solid rgb(var(--v-theme-secondary));
  padding: 16px;
}
.rationale-box {
  background: rgba(255,255,255,0.02);
  border-radius: 8px;
  padding: 12px;
  height: 100%;
}
.rationale-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: rgba(255,255,255,0.5);
  margin-bottom: 8px;
}
</style>
