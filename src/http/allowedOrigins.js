/**
 * Shared allowlist for browser origins (CORS + Socket.IO).
 *
 * An unset or empty ALLOWED_ORIGINS means NO cross-origin permission.
 * A literal `*` is accepted only as an explicit operator override.
 */

function parseAllowedOrigins(raw) {
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function resolveAllowedOrigins(env = process.env) {
  return parseAllowedOrigins(env && env.ALLOWED_ORIGINS);
}

module.exports = {
  parseAllowedOrigins,
  resolveAllowedOrigins,
};
