// backend/src/scheduler/scheduler.js
// Daily agent scheduler.
// Fires at 10:15 AM ET every market day.
// Will not run before 10:00 AM or after 3:00 PM ET (configurable buffer).
// Uses node-cron for scheduling.

import cron from 'node-cron';
import { toZonedTime, fromZonedTime, format } from 'date-fns-tz';
import { isWeekend } from 'date-fns';
import { runAgentCycle } from '../agent/orchestrator.js';
import keystore from '../keystore/keystore.js';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

const TIMEZONE = 'America/New_York';
const OPEN_BUFFER_MINUTES  = parseInt(process.env.MARKET_OPEN_BUFFER_MINUTES  || 30);  // Don't run until 10:00 AM
const CLOSE_BUFFER_MINUTES = parseInt(process.env.MARKET_CLOSE_BUFFER_MINUTES || 45);  // Don't run after 3:15 PM

// Market hours ET: 9:30 AM open, 4:00 PM close
const MARKET_OPEN_HOUR   = 9;
const MARKET_OPEN_MIN    = 30;
const MARKET_CLOSE_HOUR  = 16;
const MARKET_CLOSE_MIN   = 0;

let scheduledTask = null;
let isRunning = false;

export function startScheduler() {
  if (scheduledTask) {
    logger.warn('Scheduler already running — skipping start');
    return;
  }

  logger.info('Starting agent scheduler...');
  logger.info(`  Schedule: 10:15 AM ET daily (Mon–Fri)`);
  logger.info(`  Window: ${OPEN_BUFFER_MINUTES}min after open to ${CLOSE_BUFFER_MINUTES}min before close`);

  // Run at 10:15 AM ET, Monday through Friday
  // Cron timezone: the 'timezone' option in node-cron handles the ET conversion
  scheduledTask = cron.schedule('15 10 * * 1-5', async () => {
    await scheduledRun();
  }, {
    timezone: TIMEZONE,
    scheduled: true,
  });

  logger.info('Scheduler started — next run: next trading day at 10:15 AM ET');
  return scheduledTask;
}

export function stopScheduler() {
  if (scheduledTask) {
    scheduledTask.destroy();
    scheduledTask = null;
    logger.info('Scheduler stopped');
  }
}

export async function scheduledRun(forceRun = false) {
  if (isRunning) {
    logger.warn('Agent cycle already in progress — skipping this run');
    return { skipped: true, reason: 'Already running' };
  }

  // Time window check
  const now = toZonedTime(new Date(), TIMEZONE);
  const hour = now.getHours();
  const minute = now.getMinutes();
  const totalMinutes = hour * 60 + minute;

  const allowedStart = (MARKET_OPEN_HOUR * 60 + MARKET_OPEN_MIN) + OPEN_BUFFER_MINUTES;
  const allowedEnd   = (MARKET_CLOSE_HOUR * 60 + MARKET_CLOSE_MIN) - CLOSE_BUFFER_MINUTES;

  if (!forceRun) {
    if (isWeekend(now)) {
      logger.info(`Scheduler: skipping — weekend (${format(now, 'EEEE', { timeZone: TIMEZONE })})`);
      return { skipped: true, reason: 'Weekend' };
    }

    if (totalMinutes < allowedStart) {
      logger.info(`Scheduler: skipping — too early (${format(now, 'HH:mm', { timeZone: TIMEZONE })} ET)`);
      return { skipped: true, reason: `Too early — wait until ${Math.floor(allowedStart / 60)}:${String(allowedStart % 60).padStart(2, '0')} ET` };
    }

    if (totalMinutes > allowedEnd) {
      logger.info(`Scheduler: skipping — too late (${format(now, 'HH:mm', { timeZone: TIMEZONE })} ET)`);
      return { skipped: true, reason: `Too late — market closes at ${Math.floor(allowedEnd / 60)}:${String(allowedEnd % 60).padStart(2, '0')} ET` };
    }
  }

  // Determine active environment
  const environment = getActiveEnvironment();
  if (!environment) {
    logger.warn('Scheduler: no credentials configured for any environment — skipping');
    return { skipped: true, reason: 'No credentials configured. Add them in Settings.' };
  }

  logger.info(`Scheduler: starting scheduled run at ${format(now, 'HH:mm:ss', { timeZone: TIMEZONE })} ET (${environment})`);

  isRunning = true;
  try {
    const result = await runAgentCycle(environment);
    logger.info(`Scheduler: cycle complete — ${result.tradesExecuted || 0} trades executed`);
    return result;
  } catch (err) {
    logger.error(`Scheduler: unhandled error — ${err.message}`);
    return { success: false, error: err.message };
  } finally {
    isRunning = false;
  }
}

function getActiveEnvironment() {
  // Prefer live if credentials exist; fall back to paper
  // In Phase 1, always paper
  if (keystore.hasCredentials('live')) return 'live';
  if (keystore.hasCredentials('paper')) return 'paper';
  return null;
}

export function getSchedulerStatus() {
  const db = getDb();
  const lastRun = db.prepare(`
    SELECT * FROM agent_decisions ORDER BY decision_time DESC LIMIT 1
  `).get();

  const now = toZonedTime(new Date(), TIMEZONE);

  return {
    active: !!scheduledTask,
    isRunning,
    environment: getActiveEnvironment(),
    currentTimeET: format(now, 'yyyy-MM-dd HH:mm:ss', { timeZone: TIMEZONE }),
    lastRun: lastRun ? {
      date: lastRun.decision_date,
      time: lastRun.decision_time,
      tradesExecuted: lastRun.trades_executed,
      tradesSkipped: lastRun.trades_skipped,
      error: lastRun.error,
    } : null,
    nextScheduled: 'Next trading day at 10:15 AM ET',
  };
}
