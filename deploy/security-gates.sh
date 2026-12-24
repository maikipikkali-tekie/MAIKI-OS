#!/usr/bin/env bash
# Security gates for a live Maiki OS, run on the server from the deploy folder before go-live and after each upgrade:
#   1. preflight   deploy/.env.production has no demo settings (and lists the warnings)
#   2. live        HTTPS, certificate, old TLS refused, http sent on to https, security headers (scripts/check-live.js)
#   3. zap         OWASP ZAP baseline scan of the public address (passive: it looks, it does not attack)
# Usage: bash security-gates.sh [preflight|live|zap|all]     (default all). Exit 0 only when every gate run passed.
# The npm audit gate runs on a developer machine (npm audit --omit=dev at the repository root), not here.
set -uo pipefail
cd "$(dirname "$0")"
ENV_FILE=.env.production
WHAT=${1:-all}
dc() { docker compose --env-file "$ENV_FILE" "$@"; }
env_value() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }
[ -f "$ENV_FILE" ] || { echo "no $ENV_FILE here: copy .env.production.example and fill it in"; exit 64; }
DOMAIN=$(env_value MAIKI_DOMAIN)
failed=0
gate() { echo; echo "=== $1"; }

if [ "$WHAT" = all ] || [ "$WHAT" = preflight ]; then
  gate "preflight: $ENV_FILE"
  # the file goes in on standard input to a throwaway container of the app image (it may be readable by root only);
  # values are never printed
  if dc run --rm --no-deps -T --entrypoint node app scripts/preflight.js /dev/stdin < "$ENV_FILE"; then :; else failed=$((failed + 1)); fi
fi

if [ "$WHAT" = all ] || [ "$WHAT" = live ]; then
  gate "live: https://$DOMAIN"
  if dc exec -T app node scripts/check-live.js "https://$DOMAIN"; then :; else failed=$((failed + 1)); fi
fi

if [ "$WHAT" = all ] || [ "$WHAT" = zap ]; then
  gate "zap baseline: https://$DOMAIN"
  # The scan requests many pages; Maiki may count its refused requests as probing and block its address. Run it
  # from an address on MAIKI_NEVER_BLOCK, or unblock it afterwards on the Security page (Audit) if the report shows 403s.
  mkdir -p zap && cp -n zap-rules.tsv zap/ 2>/dev/null || true
  chmod 777 zap
  docker run --rm -v "$PWD/zap:/zap/wrk:rw" ghcr.io/zaproxy/zaproxy:stable \
    zap-baseline.py -t "https://$DOMAIN" -c zap-rules.tsv -r zap-report.html -J zap-report.json -m 3
  z=$?
  # 0 = nothing found, 2 = warnings, 1 = failures, other = the scan itself did not run
  case $z in
    0) echo "ZAP: no warnings";;
    2) echo "ZAP: warnings (see zap/zap-report.html). Fix them, or mark one IGNORE in zap-rules.tsv with the reason"; failed=$((failed + 1));;
    1) echo "ZAP: failures (see zap/zap-report.html)"; failed=$((failed + 1));;
    *) echo "ZAP did not finish (exit $z)"; failed=$((failed + 1));;
  esac
fi

echo
[ "$failed" = 0 ] && echo "all gates passed" || echo "$failed gate(s) failed"
exit $(( failed > 0 ))
