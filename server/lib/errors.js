// HttpError: thrown by handlers with a status, a short code and a plain-language detail; server.js turns it into
// the JSON answer { error, detail }.
class HttpError extends Error {
  constructor(status, code, detail) { super(detail || code); this.status = status; this.code = code; this.detail = detail; }
}
module.exports = { HttpError };
