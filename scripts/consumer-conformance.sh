#!/usr/bin/env bash
# Stage-1 conformance of the second-origin consumer, with exit codes. Writes evidence/consumer-conformance.txt.
# Needs network (checks the LIVE networks). Run from build/:  bash scripts/consumer-conformance.sh
set -u
cd "$(dirname "$0")/.."
OUT=evidence/consumer-conformance.txt
SK=vendor/agentify-website/scripts
{
  echo "# Stage-1 conformance, second-origin consumer https://tetangga.edycu.dev — $(date -u +%Y-%m-%dT%H:%MZ)"
  echo "# sponsor tools: cognizant-ai-labs/agentic-web @ ffae6f2 skills/agentify-website (vendor/agentify-website, unmodified)"
  echo "# runtime: consumer/tetangga/runtime is a real copy, byte-identical to site/runtime (test/consumer.test.mjs)"
  echo
  echo "## build_network.mjs consumer/tetangga/tetangga.hocon --manifest consumer/tetangga/agent-manifest.json --check"
  node $SK/build_network.mjs consumer/tetangga/tetangga.hocon --manifest consumer/tetangga/agent-manifest.json --check 2>&1
  echo "exit=$?"
  echo
  echo "## check_partner.mjs https://tempel.edycu.dev/pasar --origin https://tetangga.edycu.dev   (the partner this site calls, checked as THIS origin)"
  node $SK/check_partner.mjs https://tempel.edycu.dev/pasar --origin https://tetangga.edycu.dev 2>&1
  echo "exit=$?"
  echo
  echo "## check_partner.mjs https://tetangga.edycu.dev/tetangga   (this site's own live network, as any other site would call it)"
  node $SK/check_partner.mjs https://tetangga.edycu.dev/tetangga 2>&1
  echo "exit=$?"
  echo
  echo "## check_partner.mjs https://tetangga.edycu.dev/tetangga --origin https://tempel.edycu.dev   (Tempel as the caller)"
  node $SK/check_partner.mjs https://tetangga.edycu.dev/tetangga --origin https://tempel.edycu.dev 2>&1
  echo "exit=$?"
} > "$OUT"
grep -E "^(exit=|## )" "$OUT"
