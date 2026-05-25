// backend/src/utils/logger.js
import winston from 'winston';

const { createLogger, format, transports } = winston;
const { combine, timestamp, printf, colorize, errors } = format;

// Scrub any accidental credential leakage from log messages
const scrubSecrets = format((info) => {
  const scrubPatterns = [
    /APCA-API-SECRET-KEY:\s*\S+/gi,
    /APCA-API-KEY-ID:\s*\S+/gi,
    /sk-ant-[a-zA-Z0-9-]+/g,
    /secret[_-]?key['":\s]+[a-zA-Z0-9+/=]{20,}/gi,
  ];

  let msg = info.message || '';
  for (const pattern of scrubPatterns) {
    msg = msg.replace(pattern, '[REDACTED]');
  }
  info.message = msg;
  return info;
})();

const logFormat = printf(({ level, message, timestamp, stack }) => {
  return `${timestamp} [${level.toUpperCase()}] ${stack || message}`;
});

const logger = createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: combine(
    scrubSecrets,
    errors({ stack: true }),
    timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    logFormat
  ),
  transports: [
    new transports.Console({
      format: combine(
        colorize(),
        scrubSecrets,
        errors({ stack: true }),
        timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        logFormat
      )
    }),
    new transports.File({
      filename: 'logs/error.log',
      level: 'error',
      maxsize: 5_000_000,
      maxFiles: 5,
    }),
    new transports.File({
      filename: 'logs/combined.log',
      maxsize: 10_000_000,
      maxFiles: 10,
    }),
  ],
});

export default logger;