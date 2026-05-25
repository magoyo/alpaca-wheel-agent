// frontend/src/stores/appStore.js
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import axios from 'axios'

const api = axios.create({ baseURL: '/api' })

export const useAppStore = defineStore('app', () => {
  // ── State ──────────────────────────────────────────────────
  const portfolioValue = ref(null)
  const buyingPower = ref(null)
  const cashBalance = ref(null)
  const marketOpen = ref(false)
  const currentEnv = ref('paper')
  const positions = ref([])
  const openOptions = ref([])
  const agentDecisions = ref([])
  const taxSummary = ref({ current: null, prior: null })
  const refreshing = ref(false)
  const keystoreStatus = ref({ paper: false, live: false })

  const snackbar = ref({ show: false, message: '', color: 'info' })

  // ── Computed ───────────────────────────────────────────────
  const totalUnrealizedPnl = computed(() =>
    positions.value.reduce((sum, p) => sum + (p.unrealized_pnl || 0), 0)
  )

  const totalPositionsValue = computed(() =>
    positions.value.reduce((sum, p) => sum + (p.market_value || 0), 0)
  )

  // ── Actions ───────────────────────────────────────────────
  function notify(message, color = 'info') {
    snackbar.value = { show: true, message, color }
  }

  async function refreshAll() {
    refreshing.value = true
    try {
      await Promise.allSettled([
        fetchAccount(),
        fetchPositions(),
        fetchTaxSummary(),
        fetchKeystoreStatus(),
        fetchMarketStatus(),
        fetchRecentDecisions(),
      ])
    } finally {
      refreshing.value = false
    }
  }

  async function fetchAccount() {
    try {
      const { data } = await api.get('/account')
      portfolioValue.value = parseFloat(data.portfolio_value)
      buyingPower.value = parseFloat(data.buying_power)
      cashBalance.value = parseFloat(data.cash)
    } catch (err) {
      // Not configured yet — silently ignore
    }
  }

  async function fetchPositions() {
    try {
      const { data } = await api.get('/positions')
      positions.value = data
    } catch (err) {
      positions.value = []
    }
  }

  async function fetchTaxSummary() {
    try {
      const { data } = await api.get('/tax/summary')
      taxSummary.value = data
    } catch (err) {
      taxSummary.value = { current: null, prior: null }
    }
  }

  async function fetchKeystoreStatus() {
    try {
      const { data } = await api.get('/keystore')
      keystoreStatus.value = data.status
    } catch (err) {
      keystoreStatus.value = { paper: false, live: false }
    }
  }

  async function fetchMarketStatus() {
    try {
      const { data } = await api.get('/market/clock')
      marketOpen.value = data.is_open
    } catch {
      marketOpen.value = false
    }
  }

  async function fetchRecentDecisions() {
    try {
      const { data } = await api.get('/agent/decisions?limit=10')
      agentDecisions.value = data
    } catch {
      agentDecisions.value = []
    }
  }

  async function setEnvironment(env) {
    currentEnv.value = env
    await refreshAll()
  }

  return {
    // state
    portfolioValue, buyingPower, cashBalance, marketOpen, currentEnv,
    positions, openOptions, agentDecisions, taxSummary,
    refreshing, keystoreStatus, snackbar,
    // computed
    totalUnrealizedPnl, totalPositionsValue,
    // actions
    refreshAll, fetchAccount, fetchPositions, fetchTaxSummary,
    fetchKeystoreStatus, fetchMarketStatus, fetchRecentDecisions,
    setEnvironment, notify,
  }
})
