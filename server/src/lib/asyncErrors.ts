/**
 * Express 4 does not catch errors thrown by async handlers: a rejected promise (for example the
 * database being unreachable) would crash the whole server. This forwards such rejections to the
 * error handler, like Express 5 does. Import once, before any router is created.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Layer = require('express/lib/router/layer') as {
  prototype: { handle_request: (req: unknown, res: unknown, next: (err?: unknown) => void) => void; handle: unknown };
};

const original = Layer.prototype.handle_request;
Layer.prototype.handle_request = function patched(req, res, next) {
  const fn = this.handle as (...args: unknown[]) => unknown;
  if (typeof fn !== 'function' || fn.length > 3) return original.call(this, req, res, next);
  try {
    const result = fn(req, res, next) as { catch?: (cb: (e: unknown) => void) => void } | undefined;
    if (result && typeof result.catch === 'function') result.catch((err) => next(err ?? new Error('Request failed')));
  } catch (err) {
    next(err);
  }
};

export {};
