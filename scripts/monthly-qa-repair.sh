#!/usr/bin/env bash
# 월간 초안 QA → 자동 수정 → 재조립 → 재검증. 최대 2회 수정.
# 사용: bash scripts/monthly-qa-repair.sh [YYYY-MM]   (비우면 verify-report.js 가 월을 정한다)
# exit 0 = critical 0 | exit 1 = 수정 후에도 critical 남음 (editor-brief.md 확인)
set -u
ARG=${1:+--month=$1}

node generators/report/verify-report.js $ARG && exit 0
for round in 1 2; do
  echo "::group::자동 수정 $round 회차"
  node generators/report/repair-report.js $ARG; rc=$?
  echo "::endgroup::"
  [ $rc -eq 0 ] || break            # 3 = 고칠 것/적용할 것 없음, 1 = 오류
  node generators/report/assemble-monthly-report.js $ARG --force --keep-grounding || break
  node generators/report/verify-report.js $ARG && exit 0
done
echo "::warning::자동 수정 후에도 critical 남음 — content/monthly-report/<월>/editor-brief.md 확인 후 발행 전 수정"
exit 1
