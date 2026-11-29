// The x402 services' logger.
//
// These processes print third-party error text: a facilitator's settle failure, a
// seller's published terms, a payment header that would not decode. That text is
// whatever the other side put in it, so it goes through the same redacting logger
// the engine uses rather than through a bare console.log — and it goes in as an
// `err` field, never interpolated into the message.
//
// The factory takes a stream so a test can assert redaction without a network or
// a real stdout. Nothing here ever receives a seed, a key or a file path: callers
// pass addresses, hashes and transaction hashes.

import pino from 'pino';

/** Same paths the engine redacts (apps/engine/src/lib/logger.ts). Extend, never shrink. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-spectrum-signature"]',
  'headers.authorization',
  'authorization',
  'cardToken',
  '*.cardToken',
  'token',
  '*.token',
  'secret',
  '*.secret',
  'password',
  '*.password',
  'apiKey',
  '*.apiKey',
  'privateKey',
  '*.privateKey',
  'signedDelegateAction',
  '*.signedDelegateAction',
  'planSignature',
  '*.planSignature',
  'enrollCode',
  '*.enrollCode',
  'body',
  '*.body',
];

export function createLogger(destination) {
  const logger = pino(
    {
      level: process.env.PENNY_X402_LOG_LEVEL ?? 'info',
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      base: { svc: 'penny-x402' },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
  return {
    logger,
    /** A line about what this service did. An object first argument is logged as fields. */
    log: (...args) => {
      if (args.length > 1 && args[0] && typeof args[0] === 'object') {
        logger.info(args[0], args.slice(1).map(String).join(' '));
        return;
      }
      logger.info(args.map(String).join(' '));
    },
    /** A failure raised elsewhere: the error object stays a field, message included. */
    logFailure: (where, error) => {
      logger.error({ err: error }, where);
    },
  };
}

const service = createLogger(undefined);

export const log = service.log;
export const logFailure = service.logFailure;
