const attempts = new Map();

function createLoginRateLimiter({ windowMs = 15 * 60 * 1000, maxAttempts = 5 } = {}) {
  return function loginRateLimiter(req, res, next) {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const record = attempts.get(ip);

    if (record) {
      const fresh = record.filter((ts) => now - ts < windowMs);
      if (fresh.length >= maxAttempts) {
        const retryAfterSec = Math.ceil((windowMs - (now - fresh[0])) / 1000);
        res.set('Retry-After', String(retryAfterSec));
        return res.status(429).json({
          error: `Too many login attempts. Try again in ${retryAfterSec}s.`
        });
      }
      attempts.set(ip, fresh);
    }

    req.recordLoginFailure = () => {
      const list = attempts.get(ip) || [];
      list.push(Date.now());
      attempts.set(ip, list);
    };

    req.clearLoginFailures = () => {
      attempts.delete(ip);
    };

    return next();
  };
}

module.exports = {
  createLoginRateLimiter
};
