<template>
  <v-container fluid class="pa-6">

    <!-- Summary chips -->
    <v-row class="mb-4">
      <v-col cols="12" class="d-flex align-center gap-3 flex-wrap">
        <v-chip color="profit" variant="tonal" prepend-icon="mdi-eye">
          {{ countsByStatus.active || 0 }} Active
        </v-chip>
        <v-chip color="primary" variant="tonal" prepend-icon="mdi-star">
          {{ countsByStatus.priority || 0 }} Priority
        </v-chip>
        <v-chip color="warning" variant="tonal" prepend-icon="mdi-pause">
          {{ countsByStatus.paused || 0 }} Paused
        </v-chip>
        <v-chip color="loss" variant="tonal" prepend-icon="mdi-cancel">
          {{ noTradeList.length }} No-Trade
        </v-chip>
        <v-spacer />
        <v-btn color="primary" variant="tonal" prepend-icon="mdi-plus" @click="addDialog = true">
          Add Ticker
        </v-btn>
        <v-btn color="secondary" variant="tonal" prepend-icon="mdi-upload" @click="bulkDialog = true">
          Bulk Import
        </v-btn>
      </v-col>
    </v-row>

    <!-- Tabs: Watchlist / No-Trade List -->
    <v-tabs v-model="tab" color="primary" class="mb-4">
      <v-tab value="watchlist"><v-icon class="mr-2">mdi-eye</v-icon>Watchlist</v-tab>
      <v-tab value="notrade"><v-icon class="mr-2">mdi-cancel</v-icon>No-Trade List</v-tab>
    </v-tabs>

    <v-window v-model="tab">

      <!-- ── WATCHLIST TAB ───────────────────────────────────────── -->
      <v-window-item value="watchlist">

        <!-- Filter bar -->
        <div class="d-flex align-center gap-3 mb-4 flex-wrap">
          <v-btn-toggle v-model="statusFilter" mandatory color="primary" rounded="lg" density="compact">
            <v-btn value="all">All</v-btn>
            <v-btn value="active">Active</v-btn>
            <v-btn value="paused">Paused</v-btn>
            <v-btn value="removed">Removed</v-btn>
          </v-btn-toggle>
          <v-btn-toggle v-model="tierFilter" color="secondary" rounded="lg" density="compact">
            <v-btn value="">All Tiers</v-btn>
            <v-btn value="priority">Priority</v-btn>
            <v-btn value="human">Human</v-btn>
            <v-btn value="agent">Agent</v-btn>
          </v-btn-toggle>
          <v-spacer />
          <v-text-field
            v-model="search"
            placeholder="Search..."
            variant="outlined"
            density="compact"
            prepend-inner-icon="mdi-magnify"
            hide-details
            style="max-width: 200px"
          />
        </div>

        <v-card>
          <v-data-table
            :headers="headers"
            :items="filteredWatchlist"
            :search="search"
            item-value="id"
            density="comfortable"
            :sort-by="[{ key: 'screening_score', order: 'desc' }]"
          >
            <template #item.symbol="{ item }">
              <div class="d-flex align-center gap-2">
                <span class="font-weight-bold text-primary">{{ item.symbol }}</span>
                <v-chip v-if="item.tier === 'priority'" size="x-small" color="primary" variant="tonal">★ Priority</v-chip>
                <v-chip v-else-if="item.tier === 'human'" size="x-small" color="info" variant="tonal">Human</v-chip>
                <v-chip v-else size="x-small" color="secondary" variant="tonal">Agent</v-chip>
              </div>
            </template>

            <template #item.status="{ item }">
              <v-chip size="x-small" :color="statusColor(item.status)" variant="tonal">
                {{ item.status }}
              </v-chip>
            </template>

            <template #item.screening_score="{ item }">
              <v-progress-linear
                v-if="item.screening_score"
                :model-value="item.screening_score * 100"
                :color="scoreColor(item.screening_score)"
                rounded
                height="6"
                style="min-width: 60px"
              />
              <span v-else class="text-medium-emphasis text-caption">—</span>
            </template>

            <template #item.agent_rationale="{ item }">
              <span class="text-caption" style="max-width: 300px; display: block; white-space: normal;">
                {{ item.agent_rationale || '—' }}
              </span>
            </template>

            <template #item.last_reviewed="{ item }">
              <span class="text-caption">{{ formatDate(item.last_reviewed) }}</span>
            </template>

            <template #item.actions="{ item }">
              <div class="d-flex gap-1">
                <v-btn
                  v-if="item.tier !== 'priority'"
                  icon="mdi-star"
                  size="x-small"
                  variant="text"
                  color="primary"
                  title="Set as Priority"
                  @click="setTier(item, 'priority')"
                />
                <v-btn
                  v-if="item.status === 'active'"
                  icon="mdi-pause"
                  size="x-small"
                  variant="text"
                  color="warning"
                  title="Pause"
                  @click="openPauseDialog(item)"
                />
                <v-btn
                  v-if="item.status === 'paused'"
                  icon="mdi-play"
                  size="x-small"
                  variant="text"
                  color="profit"
                  title="Resume"
                  @click="resumeItem(item)"
                />
                <v-btn
                  icon="mdi-cancel"
                  size="x-small"
                  variant="text"
                  color="loss"
                  title="Add to No-Trade List"
                  @click="openNoTradeDialog(item.symbol)"
                />
                <v-btn
                  icon="mdi-delete"
                  size="x-small"
                  variant="text"
                  color="warning"
                  title="Remove from Watchlist"
                  @click="removeItem(item)"
                />
              </div>
            </template>
          </v-data-table>
        </v-card>
      </v-window-item>

      <!-- ── NO-TRADE LIST TAB ──────────────────────────────────── -->
      <v-window-item value="notrade">
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="loss" class="mr-2">mdi-cancel</v-icon>
            No-Trade List
            <v-spacer />
            <v-btn color="loss" variant="tonal" size="small" prepend-icon="mdi-plus" @click="openNoTradeDialog()">
              Add Symbol
            </v-btn>
          </v-card-title>
          <v-card-text>
            <v-alert type="info" variant="tonal" density="compact" class="mb-4">
              The agent will never open positions in these securities, regardless of screening scores.
              Human-added entries are permanent unless you remove them.
            </v-alert>
          </v-card-text>
          <v-divider />

          <v-table v-if="noTradeList.length" density="comfortable">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Reason</th>
                <th>Added By</th>
                <th>Added</th>
                <th>Permanent</th>
                <th>Expires</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in noTradeList" :key="item.id">
                <td><span class="font-weight-bold text-loss">{{ item.symbol }}</span></td>
                <td><span class="text-caption">{{ item.reason }}</span></td>
                <td><v-chip size="x-small" :color="item.added_by === 'human' ? 'info' : 'secondary'" variant="tonal">{{ item.added_by }}</v-chip></td>
                <td><span class="text-caption">{{ formatDate(item.added_at) }}</span></td>
                <td><v-icon :color="item.is_permanent ? 'loss' : 'warning'" size="16">{{ item.is_permanent ? 'mdi-lock' : 'mdi-clock' }}</v-icon></td>
                <td><span class="text-caption">{{ item.expires_at || '—' }}</span></td>
                <td>
                  <v-btn icon="mdi-delete" size="x-small" variant="text" color="warning" @click="removeNoTrade(item.symbol)" />
                </td>
              </tr>
            </tbody>
          </v-table>
          <div v-else class="pa-8 text-center text-medium-emphasis">
            <v-icon size="48" color="loss" class="mb-3">mdi-cancel</v-icon>
            <div>No-trade list is empty. Add symbols you never want the agent to trade.</div>
          </div>
        </v-card>
      </v-window-item>
    </v-window>

    <!-- ── DIALOGS ────────────────────────────────────────────── -->

    <!-- Add Single -->
    <v-dialog v-model="addDialog" max-width="480">
      <v-card>
        <v-card-title class="pa-4"><v-icon color="primary" class="mr-2">mdi-plus</v-icon>Add to Watchlist</v-card-title>
        <v-divider />
        <v-card-text class="pa-4">
          <v-text-field v-model="addForm.symbol" label="Ticker Symbol" placeholder="e.g. NVDA" variant="outlined" class="mb-3" @input="addForm.symbol = addForm.symbol.toUpperCase()" />
          <v-text-field v-model="addForm.name" label="Name (optional)" variant="outlined" class="mb-3" />
          <v-select v-model="addForm.assetClass" label="Type" :items="['stock','etf']" variant="outlined" class="mb-3" />
          <v-btn-toggle v-model="addForm.tier" mandatory color="primary" class="mb-3">
            <v-btn value="human">Normal</v-btn>
            <v-btn value="priority">★ Priority</v-btn>
          </v-btn-toggle>
          <v-textarea v-model="addForm.rationale" label="Why add this?" variant="outlined" rows="2" />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="addDialog = false">Cancel</v-btn>
          <v-btn color="primary" :loading="saving" @click="addSingle">Add</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Bulk Import -->
    <v-dialog v-model="bulkDialog" max-width="540">
      <v-card>
        <v-card-title class="pa-4"><v-icon color="secondary" class="mr-2">mdi-upload</v-icon>Bulk Import</v-card-title>
        <v-divider />
        <v-card-text class="pa-4">
          <p class="text-body-2 mb-3">Paste a comma-separated or newline-separated list of ticker symbols.</p>
          <v-textarea v-model="bulkText" label="Tickers" placeholder="NVDA, AMD, INTC&#10;TSM&#10;ASML" variant="outlined" rows="5" />
          <v-btn-toggle v-model="bulkTier" mandatory color="primary" class="mt-3">
            <v-btn value="human">Normal</v-btn>
            <v-btn value="priority">★ Priority</v-btn>
          </v-btn-toggle>
          <div v-if="bulkResult" class="mt-3">
            <v-chip color="profit" variant="tonal" class="mr-2">✓ {{ bulkResult.added?.length || 0 }} added</v-chip>
            <v-chip v-if="bulkResult.blocked?.length" color="loss" variant="tonal">✗ {{ bulkResult.blocked?.length }} blocked (no-trade list)</v-chip>
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="bulkDialog = false; bulkResult = null">Close</v-btn>
          <v-btn color="secondary" :loading="saving" @click="bulkImport">Import</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- No-Trade Add -->
    <v-dialog v-model="noTradeDialog" max-width="480">
      <v-card>
        <v-card-title class="pa-4"><v-icon color="loss" class="mr-2">mdi-cancel</v-icon>Add to No-Trade List</v-card-title>
        <v-divider />
        <v-card-text class="pa-4">
          <v-text-field v-model="noTradeForm.symbol" label="Ticker Symbol" variant="outlined" class="mb-3" @input="noTradeForm.symbol = noTradeForm.symbol.toUpperCase()" />
          <v-text-field v-model="noTradeForm.reason" label="Reason (required)" placeholder="e.g. Insider knowledge, ethical exclusion..." variant="outlined" class="mb-3" />
          <v-checkbox v-model="noTradeForm.isPermanent" label="Permanent (no expiry)" color="loss" />
          <v-text-field v-if="!noTradeForm.isPermanent" v-model="noTradeForm.expiresAt" label="Expires on" type="date" variant="outlined" />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="noTradeDialog = false">Cancel</v-btn>
          <v-btn color="loss" :loading="saving" @click="addNoTrade">Add to No-Trade List</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Pause Dialog -->
    <v-dialog v-model="pauseDialog" max-width="400">
      <v-card>
        <v-card-title class="pa-4">Pause {{ pauseTarget?.symbol }}</v-card-title>
        <v-card-text>
          <v-select v-model="pauseDays" label="Pause duration" :items="[{title:'3 days',value:3},{title:'7 days',value:7},{title:'14 days',value:14},{title:'30 days',value:30}]" variant="outlined" class="mb-3" />
          <v-text-field v-model="pauseReason" label="Reason (optional)" variant="outlined" />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="pauseDialog = false">Cancel</v-btn>
          <v-btn color="warning" @click="pauseItem">Pause</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

  </v-container>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import axios from 'axios'
import { useAppStore } from '@/stores/appStore'

const api = axios.create({ baseURL: '/api' })
const appStore = useAppStore()

const tab = ref('watchlist')
const watchlist = ref([])
const noTradeList = ref([])
const counts = ref([])
const loading = ref(false)
const saving = ref(false)
const search = ref('')
const statusFilter = ref('active')
const tierFilter = ref('')

// Dialogs
const addDialog = ref(false)
const bulkDialog = ref(false)
const noTradeDialog = ref(false)
const pauseDialog = ref(false)

const addForm = ref({ symbol: '', name: '', assetClass: 'stock', tier: 'human', rationale: '' })
const bulkText = ref('')
const bulkTier = ref('human')
const bulkResult = ref(null)
const noTradeForm = ref({ symbol: '', reason: '', isPermanent: true, expiresAt: '' })
const pauseTarget = ref(null)
const pauseDays = ref(7)
const pauseReason = ref('')

const headers = [
  { title: 'Symbol', key: 'symbol', sortable: true },
  { title: 'Type', key: 'asset_class', sortable: true },
  { title: 'Status', key: 'status', sortable: true },
  { title: 'Score', key: 'screening_score', sortable: true },
  { title: 'Rationale', key: 'agent_rationale', sortable: false },
  { title: 'Last Reviewed', key: 'last_reviewed', sortable: true },
  { title: '', key: 'actions', sortable: false, align: 'end' },
]

const filteredWatchlist = computed(() => {
  if (!Array.isArray(watchlist.value)) return []
  return watchlist.value.filter(w => {
    const sf = statusFilter.value || 'active'
    if (sf !== 'all' && w.status !== sf) return false
    if (tierFilter.value && w.tier !== tierFilter.value) return false
    return true
  })
})

const countsByStatus = computed(() => {
  const c = {}
  if (Array.isArray(counts.value)) {
    for (const row of counts.value) c[row.status] = row.cnt
  }
  return c
})

const statusColor = s => ({ active: 'profit', paused: 'warning', removed: 'surface' }[s] || 'surface')
const scoreColor  = s => s >= 0.7 ? 'profit' : s >= 0.5 ? 'warning' : 'loss'
const formatDate  = d => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—'

async function load() {
  loading.value = true
  try {
    const [wl, nt] = await Promise.all([
      api.get('/watchlist?status=all'),
      api.get('/watchlist/no-trade'),
    ])
    // Handle both { watchlist, counts } object and plain array (backwards compat)
    const wlData = wl.data
    if (Array.isArray(wlData)) {
      watchlist.value = wlData
      counts.value = []
    } else {
      watchlist.value = wlData.watchlist || []
      counts.value = wlData.counts || []
    }
    noTradeList.value = Array.isArray(nt.data) ? nt.data : []
  } catch(e) { console.error(e) } finally { loading.value = false }
}

async function addSingle() {
  if (!addForm.value.symbol) return
  saving.value = true
  try {
    const sym = addForm.value.symbol
    await api.post('/watchlist', {
      symbol:        addForm.value.symbol,
      name:          addForm.value.name,
      assetClass:    addForm.value.assetClass,
      tier:          addForm.value.tier,
      agentRationale: addForm.value.rationale,
    })
    addDialog.value = false
    addForm.value = { symbol: '', name: '', assetClass: 'stock', tier: 'human', rationale: '' }
    appStore.notify(`${sym} added to watchlist`, 'success')
    await load()
  } catch(e) {
    appStore.notify(e.response?.data?.error || e.message, 'error')
  } finally { saving.value = false }
}

async function bulkImport() {
  const symbols = bulkText.value
    .split(/[\n,]+/)
    .map(s => s.trim().toUpperCase())
    .filter(Boolean)
  if (!symbols.length) return
  saving.value = true
  try {
    const { data } = await api.post('/watchlist/bulk', { symbols, tier: bulkTier.value })
    bulkResult.value = data
    appStore.notify(`${data.added?.length || 0} symbols imported`, 'success')
    await load()
  } catch(e) {
    appStore.notify(e.message, 'error')
  } finally { saving.value = false }
}

async function removeItem(item) {
  await api.delete(`/watchlist/${item.symbol}`)
  appStore.notify(`${item.symbol} removed`, 'warning')
  await load()
}

async function resumeItem(item) {
  await api.patch(`/watchlist/${item.symbol}`, { status: 'active' })
  await load()
}

async function setTier(item, tier) {
  await api.patch(`/watchlist/${item.symbol}`, { tier })
  await load()
}

function openPauseDialog(item) {
  pauseTarget.value = item
  pauseReason.value = ''
  pauseDialog.value = true
}

async function pauseItem() {
  await api.patch(`/watchlist/${pauseTarget.value.symbol}`, {
    status: 'paused', pauseDays: pauseDays.value, pauseReason: pauseReason.value
  })
  pauseDialog.value = false
  await load()
}

function openNoTradeDialog(symbol = '') {
  noTradeForm.value = { symbol, reason: '', isPermanent: true, expiresAt: '' }
  noTradeDialog.value = true
}

async function addNoTrade() {
  if (!noTradeForm.value.symbol || !noTradeForm.value.reason) {
    appStore.notify('Symbol and reason are required', 'error')
    return
  }
  saving.value = true
  try {
    await api.post('/watchlist/no-trade', noTradeForm.value)
    noTradeDialog.value = false
    appStore.notify(`${noTradeForm.value.symbol} added to no-trade list`, 'success')
    await load()
  } catch(e) {
    appStore.notify(e.message, 'error')
  } finally { saving.value = false }
}

async function removeNoTrade(symbol) {
  await api.delete(`/watchlist/no-trade/${symbol}`)
  appStore.notify(`${symbol} removed from no-trade list`, 'info')
  await load()
}

onMounted(load)
</script>