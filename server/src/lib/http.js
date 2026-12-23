export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** Wrap an async route so rejections reach the error handler. */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function errorHandler(log) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', message: 'Body must be valid JSON' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'too_large', message: 'Body too large' });
    }
    if (err instanceof HttpError) {
      if (err.extra.retryAfterSec) res.set('Retry-After', String(err.extra.retryAfterSec));
      return res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
    }
    log.error({ err: err?.stack || String(err), path: req.path }, 'unhandled error');
    res.status(500).json({ error: 'internal', message: 'Something went wrong' });
  };
}
