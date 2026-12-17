class HttpError extends Error {
  constructor(status, code, detail) { super(detail || code); this.status = status; this.code = code; this.detail = detail; }
}
module.exports = { HttpError };
