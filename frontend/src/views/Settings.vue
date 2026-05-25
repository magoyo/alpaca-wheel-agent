<template>
  <v-container fluid class="pa-6" style="max-width: 900px;">
    <v-row>

      <!-- API Key Management -->
      <v-col cols="12">
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="primary" class="mr-2">mdi-key</v-icon>
            Alpaca API Credentials
          </v-card-title>
          <v-divider />
          <v-card-text>
            <v-alert type="info" variant="tonal" class="mb-4" icon="mdi-shield-lock">
              <strong>Security:</strong> Keys are encrypted with AES-256-GCM and stored locally in the database.
              They are never logged, never sent to the frontend after saving, and never appear in plain text on disk.
            </v-alert>

            <!-- Environment Tabs -->
            <v-tabs v-model="envTab" color="primary" class="mb-4">
              <v-tab value="paper">
                <v-icon class="mr-2">mdi-flask</v-icon>
                Paper Trading
                <v-icon v-if="keystoreStatus.paper" color="profit" size="16" class="ml-2">mdi-check-circle</v-icon>
              </v-tab>
              <v-tab value="live">
                <v-icon class="mr-2">mdi-bank</v-icon>
                Live Trading
                <v-icon v-if="keystoreStatus.live" color="profit" size="16" class="ml-2">mdi-check-circle</v-icon>
                <v-chip size="x-small" color="warning" class="ml-2">Phase 2</v-chip>
              </v-tab>
            </v-tabs>

            <v-window v-model="envTab">
              <v-window-item v-for="env in ['paper', 'live']" :key="env" :value="env">
                <v-row>
                  <v-col cols="12">
                    <v-alert
                      v-if="env === 'live'"
                      type="warning"
                      variant="tonal"
                      class="mb-4"
                      icon="mdi-alert"
                    >
                      <strong>Warning:</strong> Live credentials connect to a real money account.
                      The agent will execute real trades autonomously. Only configure this when you're
                      ready for Phase 2.
                    </v-alert>
                  </v-col>

                  <v-col cols="12" md="6">
                    <v-text-field
                      v-model="forms[env].keyId"
                      label="API Key ID"
                      placeholder="PK..."
                      variant="outlined"
                      prepend-inner-icon="mdi-identifier"
                      :type="showKeys[env] ? 'text' : 'password'"
                      :append-inner-icon="showKeys[env] ? 'mdi-eye-off' : 'mdi-eye'"
                      @click:append-inner="showKeys[env] = !showKeys[env]"
                      autocomplete="off"
                      spellcheck="false"
                    />
                  </v-col>
                  <v-col cols="12" md="6">
                    <v-text-field
                      v-model="forms[env].secretKey"
                      label="Secret Key"
                      variant="outlined"
                      type="password"
                      prepend-inner-icon="mdi-lock"
                      autocomplete="off"
                      spellcheck="false"
                    />
                  </v-col>
                  <v-col cols="12" md="6">
                    <v-text-field
                      v-model="forms[env].label"
                      label="Label (optional)"
                      placeholder="e.g. My Alpaca Paper Account"
                      variant="outlined"
                      prepend-inner-icon="mdi-tag"
                    />
                  </v-col>
                  <v-col cols="12" class="d-flex gap-3 flex-wrap">
                    <v-btn
                      color="primary"
                      :loading="saving[env]"
                      :disabled="!forms[env].keyId || !forms[env].secretKey"
                      prepend-icon="mdi-content-save-lock"
                      @click="saveKeys(env)"
                    >
                      Save & Encrypt
                    </v-btn>
                    <v-btn
                      v-if="keystoreStatus[env]"
                      color="info"
                      variant="tonal"
                      :loading="validating[env]"
                      prepend-icon="mdi-check-network"
                      @click="validateKeys(env)"
                    >
                      Test Connection
                    </v-btn>
                    <v-btn
                      v-if="keystoreStatus[env]"
                      color="loss"
                      variant="tonal"
                      prepend-icon="mdi-delete"
                      @click="confirmDelete(env)"
                    >
                      Remove Keys
                    </v-btn>
                  </v-col>

                  <!-- Validation Result -->
                  <v-col cols="12" v-if="validationResult[env]">
                    <v-alert
                      :type="validationResult[env].valid ? 'success' : 'error'"
                      variant="tonal"
                      :icon="validationResult[env].valid ? 'mdi-check-circle' : 'mdi-close-circle'"
                    >
                      <span v-if="validationResult[env].valid">
                        ✓ Connected — Account ID: {{ validationResult[env].accountId }}
                        (Status: {{ validationResult[env].status }})
                      </span>
                      <span v-else>
                        ✗ Connection failed: {{ validationResult[env].error }}
                      </span>
                    </v-alert>
                  </v-col>
                </v-row>
              </v-window-item>
            </v-window>
          </v-card-text>
        </v-card>
      </v-col>

      <!-- Active Environment -->
      <v-col cols="12" md="6">
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="secondary" class="mr-2">mdi-server</v-icon>
            Active Environment
          </v-card-title>
          <v-divider />
          <v-card-text>
            <p class="text-body-2 text-medium-emphasis mb-4">
              Switch between paper and live environments. The agent will use whichever is selected.
            </p>
            <v-btn-toggle v-model="activeEnv" mandatory color="primary" rounded="lg">
              <v-btn value="paper" :disabled="!keystoreStatus.paper">
                <v-icon class="mr-2">mdi-flask</v-icon>
                Paper
              </v-btn>
              <v-btn value="live" :disabled="!keystoreStatus.live" color="warning">
                <v-icon class="mr-2">mdi-bank</v-icon>
                Live
              </v-btn>
            </v-btn-toggle>
          </v-card-text>
        </v-card>
      </v-col>

      <!-- Cash Yield Settings -->
      <v-col cols="12" md="6">
        <v-card>
          <v-card-title class="d-flex align-center pa-4">
            <v-icon color="info" class="mr-2">mdi-percent</v-icon>
            Cash Yield Optimization
          </v-card-title>
          <v-divider />
          <v-card-text>
            <p class="text-body-2 text-medium-emphasis mb-4">
              In Phase 2 (live account), uninvested cash earns 3.3% APY.
              The agent considers this opportunity cost when sizing positions.
            </p>
            <v-text-field
              v-model="cashYield"
              label="Cash Yield APY (%)"
              variant="outlined"
              type="number"
              suffix="%"
              hint="Used for opportunity cost calculations in position sizing"
              persistent-hint
            />
            <v-chip class="mt-3" color="warning" variant="tonal" size="small">
              Paper trading: cash earns 0%. Agent still optimizes for Phase 2 metrics.
            </v-chip>
          </v-card-text>
        </v-card>
      </v-col>

    </v-row>

    <!-- Delete Confirm Dialog -->
    <v-dialog v-model="deleteDialog.show" max-width="400">
      <v-card>
        <v-card-title>Remove {{ deleteDialog.env }} credentials?</v-card-title>
        <v-card-text>
          This will permanently delete the encrypted API keys for the
          <strong>{{ deleteDialog.env }}</strong> environment. You'll need to re-enter them to use the agent again.
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="deleteDialog.show = false">Cancel</v-btn>
          <v-btn color="error" @click="deleteKeys(deleteDialog.env)">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

  </v-container>
</template>

<script setup>
import { ref, reactive, computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useAppStore } from '@/stores/appStore'
import axios from 'axios'

const api = axios.create({ baseURL: '/api' })
const appStore = useAppStore()
const { keystoreStatus, currentEnv } = storeToRefs(appStore)

const envTab = ref('paper')
const activeEnv = computed({
  get: () => currentEnv.value,
  set: (v) => appStore.setEnvironment(v)
})
const cashYield = ref(3.3)

const forms = reactive({
  paper: { keyId: '', secretKey: '', label: '' },
  live: { keyId: '', secretKey: '', label: '' },
})
const showKeys = reactive({ paper: false, live: false })
const saving = reactive({ paper: false, live: false })
const validating = reactive({ paper: false, live: false })
const validationResult = reactive({ paper: null, live: null })
const deleteDialog = reactive({ show: false, env: null })

async function saveKeys(env) {
  saving[env] = true
  try {
    await api.post('/keystore', {
      environment: env,
      keyId: forms[env].keyId,
      secretKey: forms[env].secretKey,
      label: forms[env].label,
    })
    forms[env] = { keyId: '', secretKey: '', label: '' }
    await appStore.fetchKeystoreStatus()
    appStore.notify(`${env} credentials saved and encrypted`, 'success')
    // Auto-validate after save
    await validateKeys(env)
  } catch (err) {
    appStore.notify(`Failed to save: ${err.response?.data?.error || err.message}`, 'error')
  } finally {
    saving[env] = false
  }
}

async function validateKeys(env) {
  validating[env] = true
  validationResult[env] = null
  try {
    const { data } = await api.post('/keystore/validate', { environment: env })
    validationResult[env] = data
  } catch (err) {
    validationResult[env] = { valid: false, error: err.message }
  } finally {
    validating[env] = false
  }
}

function confirmDelete(env) {
  deleteDialog.env = env
  deleteDialog.show = true
}

async function deleteKeys(env) {
  try {
    await api.delete(`/keystore/${env}`)
    await appStore.fetchKeystoreStatus()
    validationResult[env] = null
    appStore.notify(`${env} credentials removed`, 'warning')
  } catch (err) {
    appStore.notify(`Failed to delete: ${err.message}`, 'error')
  } finally {
    deleteDialog.show = false
  }
}
</script>
