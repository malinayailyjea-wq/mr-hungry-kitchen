// Simple in-memory rate limiter for sensitive auth/password routes
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 20, message } = {}) {
  const attemptsByIp = new Map();

  return (req, res, next) => {
    const now = Date.now();
    const clientIp =
      req.ip ||
      req.headers['x-forwarded-for'] ||
      req.socket?.remoteAddress ||
      'unknown';

    const record = attemptsByIp.get(clientIp);

    if (!record || now - record.windowStart > windowMs) {
      attemptsByIp.set(clientIp, { windowStart: now, count: 1 });
      return next();
    }

    if (record.count >= max) {
      return res.status(429).json({
        success: false,
        message: message || 'Too many requests. Please try again later.'
      });
    }

    record.count += 1;
    return next();
  };
}

// Limits repeated requests to /api/login and /api/change-password
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 25,
  message: 'Too many authentication attempts. Please wait a few minutes and try again.'
});

// Trims leading/trailing spaces on string values in req.body
function sanitizeBodyStrings(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    for (const key of Object.keys(req.body)) {
      if (typeof req.body[key] === 'string') {
        req.body[key] = req.body[key].trim();
      }
    }
  }
  next();
}

// Rejects empty JSON bodies on POST, PUT, and PATCH requests
function requireJsonBody(req, res, next) {
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    if (!req.body || typeof req.body !== 'object' || Object.keys(req.body).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Request body cannot be empty.'
      });
    }
  }
  next();
}

module.exports = {
  authLimiter,
  sanitizeBodyStrings,
  requireJsonBody
};