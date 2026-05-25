// backend/src/alpaca/client.js
// Alpaca REST API v2 client.
// Credentials come exclusively from the encrypted keystore.
// Supports both paper and live environments.

import fetch from 'node-fetch';
import keystore from '../keystore/keystore.js';
import logger from '../utils/logger.js';

const BASE_URLS = {
  paper: {
    trading: 'https://paper-api.alpaca.markets',
    data: 'https://data.alpaca.markets',
  },
  live: {
    trading: 'https://api.alpaca.markets',
    data: 'https://data.alpaca.markets',
  }
};

class AlpacaClient {
  constructor(environment = 'paper') {
    this.environment = environment;
    this._credCache = null;
    this._credCacheTime = 0;
    this.CACHE_TTL_MS = 60_000; // Re-fetch creds from keystore every 60s max
  }

  _getCredentials() {
    const now = Date.now();
    if (this._credCache && (now - this._credCacheTime) < this.CACHE_TTL_MS) {
      return this._credCache;
    }
    const creds = keystore.getCredentials(this.environment);
    if (!creds) {
      throw new Error(
        `No Alpaca credentials found for "${this.environment}" environment. ` +
        'Please add them via the dashboard Settings page.'
      );
    }
    this._credCache = creds;
    this._credCacheTime = now;
    return creds;
  }

  _headers() {
    const { keyId, secretKey } = this._getCredentials();
    return {
      'APCA-API-KEY-ID': keyId,
      'APCA-API-SECRET-KEY': secretKey,
      'Content-Type': 'application/json',
    };
  }

  async _request(baseType, path, options = {}) {
    const base = BASE_URLS[this.environment][baseType];
    const url = `${base}${path}`;
    const method = options.method || 'GET';

    try {
      const res = await fetch(url, {
        method,
        headers: this._headers(),
        body: options.body ? JSON.stringify(options.body) : undefined,
      });

      // Never log headers (contains credentials)
      logger.debug(`Alpaca ${method} ${path} → ${res.status}`);

      if (!res.ok) {
        const errText = await res.text();
        let errMsg;
        try { errMsg = JSON.parse(errText).message; } catch { errMsg = errText; }
        throw new Error(`Alpaca API error ${res.status}: ${errMsg}`);
      }

      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch (err) {
      logger.error(`Alpaca request failed: ${method} ${path} — ${err.message}`);
      throw err;
    }
  }

  // ============================================================
  // ACCOUNT
  // ============================================================

  async getAccount() {
    return this._request('trading', '/v2/account');
  }

  async getPortfolioHistory(period = '1M', timeframe = '1D') {
    return this._request('trading', `/v2/account/portfolio/history?period=${period}&timeframe=${timeframe}`);
  }

  // ============================================================
  // POSITIONS
  // ============================================================

  async getPositions() {
    return this._request('trading', '/v2/positions');
  }

  async getPosition(symbol) {
    return this._request('trading', `/v2/positions/${symbol}`);
  }

  async closePosition(symbol, qty = null) {
    const path = `/v2/positions/${symbol}${qty ? `?qty=${qty}` : ''}`;
    return this._request('trading', path, { method: 'DELETE' });
  }

  // ============================================================
  // ORDERS
  // ============================================================

  async getOrders(status = 'open', limit = 100) {
    return this._request('trading', `/v2/orders?status=${status}&limit=${limit}&direction=desc`);
  }

  async getOrder(orderId) {
    return this._request('trading', `/v2/orders/${orderId}`);
  }

  /**
   * Place a stock order.
   */
  async placeStockOrder({ symbol, qty, side, type = 'market', limitPrice, timeInForce = 'day', extendedHours = false }) {
    const body = {
      symbol,
      qty: String(qty),
      side,           // 'buy' | 'sell'
      type,           // 'market' | 'limit'
      time_in_force: timeInForce,
      extended_hours: extendedHours,
    };
    if (type === 'limit' && limitPrice) {
      body.limit_price = String(limitPrice);
    }

    logger.info(`Order: ${side} ${qty} ${symbol} @ ${type === 'limit' ? limitPrice : 'market'}`);
    return this._request('trading', '/v2/orders', { method: 'POST', body });
  }

  /**
   * Place an options order.
   * legs: array of { symbol (OCC), side, ratio_qty }
   * For single-leg: pass one leg.
   */
  async placeOptionOrder({ legs, orderClass = 'simple', type = 'limit', limitPrice, timeInForce = 'day', qty = 1 }) {
    let body;

    if (legs.length === 1) {
      // Single-leg option order
      body = {
        symbol: legs[0].symbol,   // Full OCC symbol e.g. AAPL240119C00200000
        qty: String(qty),
        side: legs[0].side,       // 'buy' | 'sell'
        type,
        time_in_force: timeInForce,
        limit_price: limitPrice ? String(limitPrice) : undefined,
      };
    } else {
      // Multi-leg (not used in wheel but here for PMCC management)
      body = {
        type,
        time_in_force: timeInForce,
        order_class: 'mleg',
        legs: legs.map(l => ({
          symbol: l.symbol,
          side: l.side,
          ratio_qty: String(l.ratio_qty || 1),
          position_intent: l.position_intent,
        })),
        limit_price: limitPrice ? String(limitPrice) : undefined,
      };
    }

    logger.info(`Option order: ${JSON.stringify(legs.map(l => `${l.side} ${l.symbol}`))}`);
    return this._request('trading', '/v2/orders', { method: 'POST', body });
  }

  async cancelOrder(orderId) {
    return this._request('trading', `/v2/orders/${orderId}`, { method: 'DELETE' });
  }

  async cancelAllOrders() {
    return this._request('trading', '/v2/orders', { method: 'DELETE' });
  }

  // ============================================================
  // MARKET DATA — Stocks
  // ============================================================

  async getLatestQuote(symbol) {
    return this._request('data', `/v2/stocks/${symbol}/quotes/latest`);
  }

  async getLatestTrade(symbol) {
    return this._request('data', `/v2/stocks/${symbol}/trades/latest`);
  }

  async getBars(symbol, timeframe = '1Day', start, end, limit = 100) {
    let path = `/v2/stocks/${symbol}/bars?timeframe=${timeframe}&limit=${limit}`;
    if (start) path += `&start=${start}`;
    if (end) path += `&end=${end}`;
    return this._request('data', path);
  }

  async getSnapshot(symbol) {
    return this._request('data', `/v2/stocks/${symbol}/snapshot`);
  }

  async getMultipleSnapshots(symbols) {
    const joined = symbols.join(',');
    return this._request('data', `/v2/stocks/snapshots?symbols=${joined}`);
  }

  // ============================================================
  // MARKET DATA — Options
  // ============================================================

  /**
   * Get options chain for a symbol.
   * expiration_date: YYYY-MM-DD (optional, filters to one expiry)
   */
  async getOptionsChain(underlyingSymbol, { expirationDate, optionType, strikePrice, limit = 100 } = {}) {
    let path = `/v1beta1/options/snapshots/${underlyingSymbol}?limit=${limit}`;
    if (expirationDate) path += `&expiration_date=${expirationDate}`;
    if (optionType) path += `&type=${optionType}`; // 'call' | 'put'
    if (strikePrice) path += `&strike_price_gte=${strikePrice * 0.8}&strike_price_lte=${strikePrice * 1.2}`;
    return this._request('data', path);
  }

  /**
   * Get available expiration dates for a symbol.
   */
  async getOptionExpirations(underlyingSymbol) {
    return this._request('data', `/v1beta1/options/expirations/${underlyingSymbol}`);
  }

  /**
   * Get a single option snapshot by OCC symbol.
   */
  async getOptionSnapshot(occSymbol) {
    return this._request('data', `/v1beta1/options/snapshots?symbols=${occSymbol}`);
  }

  /**
   * Get latest option quote.
   */
  async getOptionQuote(occSymbol) {
    return this._request('data', `/v1beta1/options/quotes/latest?symbols=${occSymbol}`);
  }

  // ============================================================
  // MARKET CALENDAR & CLOCK
  // ============================================================

  async getClock() {
    return this._request('trading', '/v2/clock');
  }

  async getCalendar(start, end) {
    return this._request('trading', `/v2/calendar?start=${start}&end=${end}`);
  }

  async isMarketOpen() {
    const clock = await this.getClock();
    return clock.is_open;
  }

  // ============================================================
  // ASSETS
  // ============================================================

  async getAsset(symbol) {
    return this._request('trading', `/v2/assets/${symbol}`);
  }

  async getAssets({ assetClass = 'us_equity', status = 'active' } = {}) {
    return this._request('trading', `/v2/assets?asset_class=${assetClass}&status=${status}`);
  }

  // ============================================================
  // HELPER: Build OCC option symbol
  // e.g. AAPL, 2024-01-19, 'C', 200.00 → AAPL240119C00200000
  // ============================================================
  static buildOCCSymbol(underlying, expiration, optionType, strike) {
    const date = expiration.replace(/-/g, '').substring(2); // YYMMDD
    const type = optionType.toUpperCase()[0]; // C or P
    const strikeStr = Math.round(strike * 1000).toString().padStart(8, '0');
    return `${underlying.padEnd(6)}${date}${type}${strikeStr}`;
  }

  // ============================================================
  // HELPER: Parse OCC symbol back to components
  // ============================================================
  static parseOCCSymbol(occSymbol) {
    const underlying = occSymbol.substring(0, 6).trim();
    const date = occSymbol.substring(6, 12);
    const type = occSymbol[12] === 'C' ? 'call' : 'put';
    const strike = parseInt(occSymbol.substring(13)) / 1000;
    const expiration = `20${date.substring(0, 2)}-${date.substring(2, 4)}-${date.substring(4, 6)}`;
    return { underlying, expiration, type, strike };
  }
}

// Singleton per environment
const clients = {};
export function getAlpacaClient(environment = 'paper') {
  if (!clients[environment]) {
    clients[environment] = new AlpacaClient(environment);
  }
  return clients[environment];
}

export default AlpacaClient;
