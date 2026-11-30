# CLAUDE.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

---

## 5. 이 저장소 (logisight — 파이프라인)

사이트 코드는 별도 저장소다 — `logisight-core`(한국), `logisight-jp`(일본).
여기는 수집·생성·검증·발행만 한다.

```
generators/report/        월간 리포트 (2-pass 생성 → 조립 → 검증 → 발행)
generators/weekly-report/ 주간
generators/jp-report/     일본판        generators/jp-news/  일본 뉴스 수집
generators/web/           사이트용 산출물   generators/email/  뉴스레터
supabase/functions/       Edge Functions 10개
supabase/migrations/      103개 — 기존 파일 수정 금지, 새 파일로만 추가
content/drafts/           조립본 — 검증이 읽는 파일
content/monthly-report/   섹션 원본 + QA 리포트 + 근거 스냅샷
content/published/        발행된 PDF
```

### 월간 리포트 루프

```bash
npm run monthly:assemble -- --force              # 섹션 → 조립본 (--force 없으면 draft 건너뜀)
node generators/report/verify-report.js --month=2026-11
npm run monthly:pdf     -- --month=2026-11
npm run monthly:publish -- --month=2026-11
```

### 함정

- **검증은 조립본을 읽는다** — `content/drafts/monthly-analysis-<월>.md`.
  `content/monthly-report/<월>/*.md` 만 고치고 검증하면 **옛 본문을 검증한다.**
  섹션을 고쳤으면 반드시 assemble 을 다시 돌린 뒤 검증한다.
- **부분 재생성 금지** — 섹션마다 데이터 빈티지가 갈려 같은 지표가 섹션 간 모순된다.
- **Monthly Report Publish 는 이미 발행된 달을 건너뛴다**(`scripts/next-unpublished-month.mjs`).
  재발행은 workflow_dispatch 의 `month` 를 직접 넣는다. `publishReport` 는 결정적 id
  (`<type>-<period_start>`)로 upsert 하므로 재발행이 안전하다(중복 행 없음).
- **report-lint 의 숫자 추출기가 `대` 를 단위로 자른다** — `"11,572 대 SCFI"` → `11`.
  `A 대 B` 비교는 괄호로 쓴다: `+1,373(KCCI 11,572, SCFI 10,199)`.
- **`derived-grounding.md` 의 `얼린 시각` 숫자가 수치 화이트리스트에 섞인다** —
  같은 리포트의 warn 수가 조립 시각에 따라 달라진다. critical 에는 영향 없음.
- **Edge Function 배포는 main 푸시**(`deploy-functions.yml`).
  `supabase functions deploy` 는 차단된다.
