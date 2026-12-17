// Input hygiene for anything a person can type. Reject rather than "fix":
// wrong types, control characters and oversized text never reach the database.
const { HttpError } = require("./errors");

function text(value, { field, min = 0, max, required = false }) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new HttpError(400, "invalid_request", `${field} is required`);
    return "";
  }
  if (typeof value !== "string") throw new HttpError(400, "invalid_request", `${field} must be text`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) {
    throw new HttpError(400, "invalid_request", `${field} contains control characters`);
  }
  const v = value.trim();
  if (required && v.length < min) throw new HttpError(400, "invalid_request", `${field} must be at least ${min} characters`);
  if (v.length > max) throw new HttpError(400, "invalid_request", `${field} must be at most ${max} characters`);
  return v;
}

function oneOf(value, allowed, { field, required = true, fallback } = {}) {
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback;
    if (required) throw new HttpError(400, "invalid_request", `${field} is required`);
    return undefined;
  }
  if (!allowed.includes(value)) throw new HttpError(400, "invalid_request", `${field} must be one of: ${allowed.join(", ")}`);
  return value;
}

module.exports = { text, oneOf };
