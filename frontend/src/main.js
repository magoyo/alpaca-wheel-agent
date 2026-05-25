import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import { createRouter, createWebHistory } from 'vue-router'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import '@mdi/font/css/materialdesignicons.css'
import 'vuetify/styles'

import App from './App.vue'
import Dashboard from './views/Dashboard.vue'
import Positions from './views/Positions.vue'
import OptionsView from './views/OptionsView.vue'
import TaxLog from './views/TaxLog.vue'
import DecisionLog from './views/DecisionLog.vue'
import Watchlist from './views/Watchlist.vue'
import Settings from './views/Settings.vue'

const vuetify = createVuetify({
  components,
  directives,
  theme: {
    defaultTheme: 'dark',
    themes: {
      dark: {
        dark: true,
        colors: {
          primary: '#00D4AA',       // teal-green — wealth, growth
          secondary: '#7C4DFF',     // purple — sophistication
          surface: '#1A1D2E',       // deep navy
          background: '#0F1120',    // near-black
          profit: '#00C896',        // green
          loss: '#FF5252',          // red
          warning: '#FFB74D',       // amber
          info: '#40C4FF',          // light blue
        }
      }
    }
  },
  defaults: {
    VCard: { rounded: 'lg', elevation: 2 },
    VBtn: { rounded: 'lg' },
    VChip: { rounded: 'lg' },
  }
})

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/dashboard' },
    { path: '/dashboard', component: Dashboard, meta: { title: 'Dashboard' } },
    { path: '/positions', component: Positions, meta: { title: 'Positions' } },
    { path: '/options', component: OptionsView, meta: { title: 'Options' } },
    { path: '/tax', component: TaxLog, meta: { title: 'Tax Log' } },
    { path: '/decisions', component: DecisionLog, meta: { title: 'Decision Log' } },
    { path: '/watchlist', component: Watchlist, meta: { title: 'Watchlist' } },
    { path: '/settings', component: Settings, meta: { title: 'Settings' } },
  ]
})

router.afterEach((to) => {
  document.title = `${to.meta.title || 'Wheel Agent'} — Alpaca Wheel Agent`
})

const pinia = createPinia()
const app = createApp(App)

app.use(pinia)
app.use(router)
app.use(vuetify)
app.mount('#app')
