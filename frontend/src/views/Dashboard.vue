<template>
  <v-container fluid class="pa-6">

    <!-- Portfolio Summary Cards -->
    <v-row class="mb-6">
      <v-col cols="12" sm="6" lg="3">
        <StatCard
          title="Portfolio Value"
          :value="formatCurrency(portfolioValue)"
          icon="mdi-cash-multiple"
          color="primary"
          :subtitle="portfolioValue ? 'Total account value' : 'Not configured'"
        />
      </v-col>
      <v-col cols="12" sm="6" lg="3">
        <StatCard
          title="Buying Power"
          :value="formatCurrency(buyingPower)"
          icon="mdi-lightning-bolt"
          color="secondary"
          subtitle="Available for new positions"
        />
      </v-col>
      <v-col cols="12" sm="6" lg="3">
        <StatCard
          title="Unrealized P&L"
          :value="formatCurrency(totalUnrealizedPnl)"
          :value-color="totalUnrealizedPnl >= 0 ? 'profit' : 'loss'"
          icon="mdi-trending-up"
          :color="totalUnrealizedPnl >= 0 ? 'profit' : 'loss'"
          subtitle="Open positions"
        />
      </v-col>
      <v-col cols="12" sm="6" lg="3">
        <StatCard
          title="YTD Premium"
          :value="formatCurrency(taxSummary.current?.total_premium_income)"
          icon="mdi-receipt"
          color="info"
          subtitle="Options income collected"
        />
      </v-col>
    </v-row>

    <!-- Setup Banner (shown when no credentials) -->
    <v-row v-if="!keystoreStatus.paper && !keystoreStatus.live" class="mb-6">
      <v-col cols="12">
        <v-alert
          type="warning"
          icon="mdi-key-alert"
          variant="tonal"
          title="Alpaca API Keys Required"
          text="Add your Alpaca paper trading credentials in Settings to activate the agent."
          border="start"
        >
          <template #append>
            <v-btn color="warning" variant="tonal" to="/settings" prepend-icon="mdi-cog">
              Go to Settings
            </v-btn>
          </template>
        </v-alert>
      </v-col>
    </v-row>

    <v-row>
      <!-- Current Positions -->
      <v-col cols="12" lg="8">
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="primary" class="mr-2">mdi-chart-box</v-icon>
            Current Positions
            <v-spacer />
            <v-chip size="small" color="primary" variant="tonal">{{ positions.length }}</v-chip>
          </v-card-title>
          <v-divider />

          <v-data-table
            v-if="positions.length"
            :headers="positionHeaders"
            :items="positions"
            item-value="symbol"
            density="compact"
            :hide-default-footer="positions.length <= 10"
          >
            <template #item.symbol="{ item }">
              <span class="font-weight-bold text-primary">{{ item.symbol }}</span>
            </template>
            <template #item.market_value="{ item }">
              {{ formatCurrency(item.market_value) }}
            </template>
            <template #item.unrealized_pnl="{ item }">
              <span :class="item.unrealized_pnl >= 0 ? 'text-profit' : 'text-loss'">
                {{ formatCurrency(item.unrealized_pnl) }}
                ({{ formatPct(item.unrealized_plpc) }})
              </span>
            </template>
            <template #item.asset_type="{ item }">
              <v-chip size="x-small" :color="item.asset_type === 'option' ? 'secondary' : 'info'" variant="tonal">
                {{ item.asset_type }}
              </v-chip>
            </template>
          </v-data-table>

          <div v-else class="pa-8 text-center text-medium-emphasis">
            <v-icon size="48" color="primary" class="mb-3">mdi-chart-box-outline</v-icon>
            <div>No positions yet — the agent will open positions during market hours.</div>
          </div>
        </v-card>
      </v-col>

      <!-- Agent Status + Recent Decisions -->
      <v-col cols="12" lg="4">
        <v-card class="mb-4">
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="secondary" class="mr-2">mdi-brain</v-icon>
            Agent Status
          </v-card-title>
          <v-divider />
          <v-list density="compact">
            <v-list-item prepend-icon="mdi-clock-outline" title="Next Run">
              <template #append>
                <span class="text-caption">{{ nextRunTime }}</span>
              </template>
            </v-list-item>
            <v-list-item prepend-icon="mdi-swap-horizontal" title="Day Trades Used">
              <template #append>
                <v-chip size="x-small" :color="pdtStatus.atRisk ? 'loss' : 'profit'" variant="tonal">
                  {{ pdtStatus.dayTradesUsed }} / 3
                </v-chip>
              </template>
            </v-list-item>
            <v-list-item prepend-icon="mdi-server" title="Environment">
              <template #append>
                <v-chip size="x-small" :color="currentEnv === 'paper' ? 'warning' : 'profit'" variant="tonal">
                  {{ currentEnv.toUpperCase() }}
                </v-chip>
              </template>
            </v-list-item>
            <v-list-item prepend-icon="mdi-cash-usd" title="Cash Yield (Phase 2)">
              <template #append>
                <span class="text-caption">3.30% APY</span>
              </template>
            </v-list-item>
          </v-list>
        </v-card>

        <!-- Tax Snapshot -->
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="info" class="mr-2">mdi-receipt-text</v-icon>
            Tax Snapshot (YTD)
          </v-card-title>
          <v-divider />
          <v-list density="compact" v-if="taxSummary.current">
            <v-list-item title="Short-Term Gains">
              <template #append>
                <span :class="taxSummary.current.netShortTerm >= 0 ? 'text-profit' : 'text-loss'">
                  {{ formatCurrency(taxSummary.current.netShortTerm) }}
                </span>
              </template>
            </v-list-item>
            <v-list-item title="Long-Term Gains">
              <template #append>
                <span :class="taxSummary.current.netLongTerm >= 0 ? 'text-profit' : 'text-loss'">
                  {{ formatCurrency(taxSummary.current.netLongTerm) }}
                </span>
              </template>
            </v-list-item>
            <v-list-item title="Premium Income">
              <template #append>
                <span class="text-profit">{{ formatCurrency(taxSummary.current.total_premium_income) }}</span>
              </template>
            </v-list-item>
            <v-list-item title="Dividends">
              <template #append>
                <span class="text-info">{{ formatCurrency(taxSummary.current.total_dividends) }}</span>
              </template>
            </v-list-item>
          </v-list>
          <div v-else class="pa-4 text-center text-medium-emphasis text-caption">
            No tax events recorded yet.
          </div>
          <v-card-actions>
            <v-btn variant="text" size="small" to="/tax" color="info">Full Tax Log →</v-btn>
          </v-card-actions>
        </v-card>
      </v-col>
    </v-row>

    <!-- Recent Agent Decisions -->
    <v-row class="mt-4">
      <v-col cols="12">
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="secondary" class="mr-2">mdi-history</v-icon>
            Recent Agent Decisions
            <v-spacer />
            <v-btn variant="text" size="small" to="/decisions" color="secondary">View All →</v-btn>
          </v-card-title>
          <v-divider />

          <div v-if="agentDecisions.length">
            <v-expansion-panels variant="accordion">
              <v-expansion-panel
                v-for="decision in agentDecisions.slice(0, 5)"
                :key="decision.id"
              >
                <v-expansion-panel-title>
                  <div class="d-flex align-center gap-3 w-100">
                    <v-chip size="x-small" color="secondary" variant="tonal">
                      {{ formatDate(decision.decision_date) }}
                    </v-chip>
                    <span class="text-caption">
                      {{ decision.trades_executed }} trade(s) executed
                    </span>
                    <v-spacer />
                    <span class="text-caption text-medium-emphasis">
                      Portfolio: {{ formatCurrency(decision.portfolio_value) }}
                    </span>
                  </div>
                </v-expansion-panel-title>
                <v-expansion-panel-text>
                  <div v-if="decision.decisions_json">
                    <div
                      v-for="(d, i) in parseDecisions(decision.decisions_json)"
                      :key="i"
                      class="mb-3 pa-3"
                      style="background: rgba(255,255,255,0.03); border-radius: 8px; border-left: 3px solid rgb(var(--v-theme-secondary))"
                    >
                      <div class="d-flex align-center mb-2">
                        <span class="font-weight-bold text-primary mr-2">{{ d.symbol }}</span>
                        <v-chip size="x-small" :color="actionColor(d.action)" variant="tonal">{{ d.action }}</v-chip>
                        <v-chip size="x-small" color="secondary" variant="tonal" class="ml-1">{{ d.strategy }}</v-chip>
                      </div>
                      <p class="text-body-2 mb-1"><strong>Why this trade:</strong> {{ d.rationale }}</p>
                      <p class="text-body-2 mb-1"><strong>Why this size:</strong> {{ d.sizing_rationale }}</p>
                      <p class="text-caption text-medium-emphasis" v-if="d.tax_rationale">
                        <strong>Tax note:</strong> {{ d.tax_rationale }}
                      </p>
                    </div>
                  </div>
                </v-expansion-panel-text>
              </v-expansion-panel>
            </v-expansion-panels>
          </div>
          <div v-else class="pa-8 text-center text-medium-emphasis">
            <v-icon size="48" color="secondary" class="mb-3">mdi-brain</v-icon>
            <div>The agent hasn't run yet. It will run daily at 10:15 AM ET during market hours.</div>
          </div>
        </v-card>
      </v-col>
    </v-row>

  </v-container>
</template>

<script setup>
import { computed, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import { useAppStore } from '@/stores/appStore'
import StatCard from '@/components/StatCard.vue'

const appStore = useAppStore()
const {
  portfolioValue, buyingPower, positions, taxSummary,
  totalUnrealizedPnl, keystoreStatus, currentEnv, agentDecisions
} = storeToRefs(appStore)

const pdtStatus = computed(() => ({ dayTradesUsed: 0, atRisk: false })) // fetched from API in full impl
const nextRunTime = computed(() => 'Tomorrow 10:15 AM ET')

const positionHeaders = [
  { title: 'Symbol', key: 'symbol', sortable: true },
  { title: 'Type', key: 'asset_type', sortable: true },
  { title: 'Qty', key: 'qty', sortable: true },
  { title: 'Avg Cost', key: 'avg_entry_price', sortable: true },
  { title: 'Market Value', key: 'market_value', sortable: true },
  { title: 'Unrealized P&L', key: 'unrealized_pnl', sortable: true },
]

const formatCurrency = (v) => {
  if (v == null || v === '') return '—'
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(v)
}
const formatPct = (v) => v != null ? `${(parseFloat(v) * 100).toFixed(2)}%` : '—'
const formatDate = (d) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—'
const parseDecisions = (json) => { try { return JSON.parse(json) } catch { return [] } }
const actionColor = (a) => {
  if (!a) return 'secondary'
  if (a.includes('close') || a.includes('sell')) return 'warning'
  if (a.includes('open') || a.includes('buy')) return 'profit'
  return 'info'
}

onMounted(() => appStore.refreshAll())
</script>

<style scoped>
.text-profit { color: rgb(var(--v-theme-profit)); }
.text-loss { color: rgb(var(--v-theme-loss)); }
.text-info { color: rgb(var(--v-theme-info)); }
</style>
