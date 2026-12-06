'use strict';
// generators/report/verify-report.js
// Task 5: 최종 검증기 — 발행 직전 QA 게이트.
// 조립본(monthly-analysis-<month>.md)을 기계 린트(report-lint) + Claude 적대적 교차검증으로 심사하고
// content/monthly-report/<month>/qa-report.md 를 작성한다.
// 사용법: node generators/report/verify-report.js --month=YYYY-MM
// exit 0 = critical 0(clean/warn) | exit 1 = critical ≥1 | exit 2 = 조립본 없음

const fs   = require('fs');
const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../../.env.local') });

const { resolveMonth, prevMonthOf } = require('./lib/report-month');
const { lintReport, extractNumbers } = require('./lib/report-lint');
const { loadGrounding, buildGroundingText } = require('./lib/derived-grounding');

const ANTHROPIC_KEY  = process.env.ANTHROPIC_API_KEY;
const MONTH          = resolveMonth(process.argv.slice(2), new Date());
const DRAFT_PATH     = path.resolve(__dirname, `../../content/drafts/monthly-analysis-${MONTH}.md`);
const OUT_DIR        = path.resolve(__dirname, `../../content/monthly-report/${MONTH}`);
const QA_PATH        = path.join(OUT_DIR, 'qa-report.md');
const BRIEF_PATH     = path.join(OUT_DIR, 'editor-brief.md');
// 이번 달 리포트에서 뽑아낸 전망(= 다음 달에 채점할 것). 숫자 근거로만 쓴다.
const FORECASTS_PATH = path.join(OUT_DIR, 'forecasts.json');
// "지난달 전망 점검" 표의 근거는 지난달 파일이다 ★
// 예전에는 위 FORECASTS_PATH(이번 달)를 "지난달 전망 원문"이라며 주입했다. 생성기는
// loadForecasts(직전월)을 쓰므로(run-section.js), 표는 지난달 17건으로 쓰이는데 검증은
// 이번 달 16건과 대조하게 된다 —— 그 표는 무엇을 쓰든 어긋나고, 2026-09 에서 실제로
// "17건은 창작"이라는 false critical 이 났다. 모델이 맞고 검증 근거가 틀렸던 것이다.
const PREV_FORECASTS_PATH = path.resolve(
  __dirname, `../../content/monthly-report/${prevMonthOf(MONTH)}/forecasts.json`);
const STYLE_PATH     = path.resolve(__dirname, 'MONTHLY_REPORT_STYLE.md');

function loadDraft() {
  if (!fs.existsSync(DRAFT_PATH)) {
    console.error(`ERROR: 조립본 없음: ${DRAFT_PATH}`);
    console.error(`먼저 실행하세요: node generators/report/assemble-monthly-report.js --month=${MONTH}`);
    process.exit(2);
  }
  return fs.readFileSync(DRAFT_PATH, 'utf-8');
}

// 표 라인(|...|) + forecasts.json 안의 모든 숫자를 "주입 수치"로 수집.
function collectInjectedNumbers(md) {
  const nums = [];
  for (const line of md.split('\n')) {
    if (line.trim().startsWith('|')) nums.push(...extractNumbers(line));
  }
  if (fs.existsSync(FORECASTS_PATH)) {
    try {
      const claims = JSON.parse(fs.readFileSync(FORECASTS_PATH, 'utf-8'));
      nums.push(...extractNumbers(JSON.stringify(claims)));
    } catch (e) {
      console.warn('⚠️  forecasts.json 파싱 실패(무시) —', e.message);
    }
  }
  return nums;
}

// 파생 지표(스프레드·계약-스팟 갭·KITA 갭) factText — 생성 시 프롬프트에 주입됐지만 최종 문서
// 표에는 없음. 본문이 인용한 '4주 전 스프레드' 등을 창작으로 오판하지 않도록 검증 근거로 재계산.
// 근거는 "다시 계산"하지 않고 "얼려 둔 것"을 읽는다 ★
//
// 예전에는 검증할 때마다 파생 지표·혼잡 신호를 다시 계산했다. 본문은 생성 시점에
// 고정되는데 근거만 움직이니, 통과했던 리포트가 시간이 지나면 저절로 실패했다.
// 2026-09호가 9/7 에 critical 0 이었다가 10/6 에 critical 3 으로 뒤집힌 것이
// 그 때문이다(늦게 도착한 CCFI 08-31 행, 늘어난 표본, 실시간 혼잡도).
//
// 스냅샷이 없는 옛 호는 예전처럼 재계산하되, 그 결과가 당시와 다를 수 있음을 밝힌다.
async function loadDerivedGrounding(month) {
  const frozen = loadGrounding(month);
  if (frozen) return frozen;
  console.warn(`::warning::${month} 근거 스냅샷(derived-grounding.md)이 없어 재계산한다 —`
    + ' 생성 시점과 값이 달라져 본문이 틀린 것처럼 보일 수 있다.');
  return buildGroundingText(month);
}

// MONTHLY_REPORT_STYLE.md에서 "## ★ 품질 계약" 섹션만 추출(다음 "---" 전까지).
function loadQualityContract() {
  const content = fs.readFileSync(STYLE_PATH, 'utf-8').replace(/\r\n/g, '\n');
  const m = content.match(/## ★ 품질 계약[\s\S]*?(?=\n---\n)/);
  return m ? m[0].trim() : '';
}

function buildAdversarialSystemPrompt(qualityContract) {
  return `${qualityContract}

---

너는 이 리포트를 발행 전 마지막으로 심문하는 적대적 검증자다. 본문 주장 중 (1) 문서 내 표·수치와 모순 (2) 계약 12조 위반 (3) 근거 없이 단정된 사실을 찾아라.

단, 출처 기관이 문장에 명시된 인용(예: "X에 따르면", "X 집계 기준", "X 보도")의 수치는
생성 시 주입된 뉴스 기사에서 온 것으로, 문서 내 표와의 대조 대상이 아니다 — 표·주입 데이터에
없다는 이유만으로 창작 판정하지 마라(기관 귀속 없이 단정한 수치만 창작 후보).

findings JSON만 출력: [{"severity":"critical"|"warn","rule":"...","claim":"...","why":"..."}]
발견 사항이 없으면 빈 배열 []만 출력하라. JSON 외 설명·코드펜스·서두 문구 없이 출력하라.`;
}

// 코드펜스 스트립 + robust JSON parse. 파싱 실패 시 null(호출부에서 LLM 실패로 취급).
function parseFindingsJson(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const parsed = JSON.parse(s);
    return Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    // 서두 문구·후기가 섞인 경우 첫 '['~마지막 ']' 구간만 재시도
    const a = s.indexOf('['), b = s.lastIndexOf(']');
    if (a !== -1 && b > a) {
      try {
        const parsed = JSON.parse(s.slice(a, b + 1));
        return Array.isArray(parsed) ? parsed : null;
      } catch (_) { /* fallthrough */ }
    }
    return null;
  }
}

async function runAdversarialCheck(draftMd, derivedGrounding) {
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: ANTHROPIC_KEY });
  const system = buildAdversarialSystemPrompt(loadQualityContract());
  const userContent = derivedGrounding
    ? `${draftMd}\n\n---\n\n[시스템 주입 근거 데이터 — 문서 표에는 없지만 생성 시 주입된 실측값. 본문이 이 수치를 인용한 것은 창작이 아님]\n\n${derivedGrounding}`
    : draftMd;
  // max_tokens 16000: claude-sonnet-5는 기본적으로 extended thinking을 쓰며, 이 리포트 전문(500줄+) 분량을
  // 검증하는 thinking 자체가 수천 토큰을 소모함. 4000으로는 thinking만으로 예산이 소진되어 최종 텍스트가
  // 비는 현상을 실측 확인(교신 실험) — 16000으로 상향해 실제 findings 출력을 확보.
  const res = await client.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 32000,
    system,
    messages: [{ role: 'user', content: userContent }],
  });
  console.log(`  LLM 교차검증 응답: stop=${res.stop_reason}, out=${res.usage?.output_tokens} tokens, blocks=${res.content.map(b => b.type).join(',')}`);
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  const findings = parseFindingsJson(text);
  if (findings === null) {
    // 원인 추적용 — 파싱 실패한 원문을 남긴다(레포 밖 산출물 아님, QA 디버그 전용)
    const dump = path.join(__dirname, `../../content/monthly-report/${MONTH}/llm-raw-response.txt`);
    try { fs.writeFileSync(dump, text); console.warn(`⚠️  LLM 원문 덤프: ${dump}`); } catch (_) {}
  }
  return findings;
}

function countBySeverity(findings, severity) {
  return (findings || []).filter(f => f.severity === severity).length;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function buildQaReport({ month, generatedAt, model, lintFindings, llmFindings, llmNote }) {
  const criticalCount = countBySeverity(lintFindings, 'critical') + countBySeverity(llmFindings, 'critical');
  const warnCount     = countBySeverity(lintFindings, 'warn')     + countBySeverity(llmFindings, 'warn');
  const verdict = criticalCount > 0
    ? '❌ 발행 보류 — critical 발견'
    : (warnCount > 0 ? '⚠️ 발행 가능 — warn 확인 권고' : '✅ 발행 가능 — clean');

  const lines = [];
  lines.push(`# QA 리포트 — ${month}`);
  lines.push('');
  lines.push(`- 검증 시각: ${generatedAt}`);
  lines.push(`- 검증 모델: ${model}`);
  lines.push('');
  lines.push('## 요약');
  lines.push(`- critical: ${criticalCount}`);
  lines.push(`- warn: ${warnCount}`);
  lines.push(`- 판정: ${verdict}`);
  lines.push('');
  lines.push(`## 기계 린트 findings (${lintFindings.length}건)`);
  if (lintFindings.length) {
    lines.push('| 규칙 | 심각도 | 발췌 |');
    lines.push('|---|---|---|');
    for (const f of lintFindings) lines.push(`| ${esc(f.rule)} | ${esc(f.severity)} | ${esc(f.excerpt)} |`);
  } else {
    lines.push('없음');
  }
  lines.push('');
  lines.push(`## LLM 교차검증 findings (${(llmFindings || []).length}건)`);
  if (llmNote) {
    lines.push(llmNote);
  } else if ((llmFindings || []).length) {
    lines.push('| 규칙 | 심각도 | 주장(발췌) | 사유 |');
    lines.push('|---|---|---|---|');
    for (const f of llmFindings) {
      lines.push(`| ${esc(f.rule)} | ${esc(f.severity)} | ${esc(f.claim)} | ${esc(f.why)} |`);
    }
  } else {
    lines.push('없음');
  }
  lines.push('');
  return lines.join('\n');
}

// ── 에디터 브리프 — 발행 전 30분 검수용: 가장 위험한 주장 top 10만 추림 ──────────
// 우선순위: critical(전부) → LLM warn(교차검증이 의심한 실질 주장) → 기계 warn(수치 재진술).
function buildEditorBrief({ month, generatedAt, lintFindings, llmFindings }) {
  const pick = [];
  const add = (f, src) => pick.push({ ...f, src });
  for (const f of (llmFindings || []).filter(x => x.severity === 'critical')) add(f, 'LLM');
  for (const f of (lintFindings || []).filter(x => x.severity === 'critical')) add(f, '린트');
  for (const f of (llmFindings || []).filter(x => x.severity === 'warn')) add(f, 'LLM');
  const seen = new Set();
  for (const f of (lintFindings || []).filter(x => x.severity === 'warn')) {
    const key = (f.excerpt || '').slice(0, 40);
    if (seen.has(key)) continue;
    seen.add(key);
    add(f, '린트');
  }
  const top = pick.slice(0, 10);

  const lines = [];
  lines.push(`# 에디터 브리프 — ${month}`);
  lines.push('');
  lines.push(`> 발행 전 30분 검수용. 이 ${top.length}건만 확인하면 됩니다. (전체 상세: qa-report.md)`);
  lines.push(`> 생성: ${generatedAt}`);
  lines.push('');
  if (!top.length) {
    lines.push('✅ 확인이 필요한 위험 주장이 없습니다. 표지·차트 육안 확인 후 발행 가능.');
  } else {
    lines.push('| # | 위험도 | 주장/발췌 | 왜 위험한가 | 확인 방법 |');
    lines.push('|---|---|---|---|---|');
    top.forEach((f, i) => {
      const claim = esc(f.claim || f.excerpt || '');
      const why   = esc(f.why || ({ 'number-mismatch': '본문 수치가 주입 표에 없음 — 재진술 오류 가능', 'calque': '직역·축약 표현', 'formal-ending': '금지 어미', 'inconsistent-name': '표기 혼용' }[f.rule] || f.rule));
      const how   = f.src === 'LLM' ? '해당 섹션 원문·표와 대조' : '발췌 위치 검색(Ctrl+F) 후 수정';
      lines.push(`| ${i + 1} | ${f.severity === 'critical' ? '🔴 critical' : '🟡 warn'} | ${claim.slice(0, 90)} | ${why.slice(0, 80)} | ${how} |`);
    });
    lines.push('');
    lines.push('## 3분 육안 체크리스트');
    lines.push('- [ ] 표지·목차·발행월 표기');
    lines.push('- [ ] 각 섹션 첫 페이지 차트 렌더 여부');
    lines.push('- [ ] 총론의 "이번 달 핵심" 문장이 시장 실감과 부합하는가 (전문가 판단)');
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const draftMd = loadDraft();
  let derivedGrounding = await loadDerivedGrounding(MONTH);
  // 지난달 전망 스코어카드 원문도 근거로 — '지난달 전망 점검' 표를 창작으로 오판하지 않도록
  if (fs.existsSync(PREV_FORECASTS_PATH)) {
    try {
      const prevClaims = JSON.parse(fs.readFileSync(PREV_FORECASTS_PATH, 'utf-8'));
      const claimsText = prevClaims
        .map(c => `- ${c.claim || c.text || JSON.stringify(c)}`).join('\n');
      const block = `## 지난달(${prevMonthOf(MONTH)}) 전망 원문 — 총 ${prevClaims.length}건`
        + ` ("지난달 전망 점검" 표의 근거. 본문의 건수 서술은 이 총계와 대조할 것)\n\n${claimsText}`;
      derivedGrounding = derivedGrounding ? `${derivedGrounding}\n\n${block}` : block;
    } catch (_) {}
  }
  const injectedNumbers = collectInjectedNumbers(draftMd);
  if (derivedGrounding) injectedNumbers.push(...extractNumbers(derivedGrounding));
  const { findings: lintFindings } = lintReport(draftMd, injectedNumbers);

  let llmFindings = [];
  let llmNote = null;
  let model = '기계 린트만(LLM 미실행)';

  if (!ANTHROPIC_KEY) {
    llmNote = '_LLM 검증 생략(키 없음) — 기계 린트 결과만으로 판정._';
    console.warn('⚠️  ANTHROPIC_API_KEY 없음 — 기계 린트만 수행');
  } else {
    model = 'claude-sonnet-5';
    try {
      const result = await runAdversarialCheck(draftMd, derivedGrounding);
      if (result === null) {
        llmNote = '_LLM 검증 실패(응답 파싱 불가) — 기계 린트 결과만으로 판정._';
        console.warn('⚠️  LLM findings 파싱 실패 — 기계 린트만으로 판정');
      } else {
        llmFindings = result;
      }
    } catch (e) {
      llmNote = `_LLM 검증 실패(${e.message}) — 기계 린트 결과만으로 판정._`;
      console.warn('⚠️  LLM 호출 실패 —', e.message);
    }
  }

  const generatedAt = new Date().toISOString();
  const report = buildQaReport({ month: MONTH, generatedAt, model, lintFindings, llmFindings, llmNote });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(QA_PATH, report, 'utf-8');
  fs.writeFileSync(BRIEF_PATH, buildEditorBrief({ month: MONTH, generatedAt, lintFindings, llmFindings }), 'utf-8');
  console.log(`📝 에디터 브리프 작성: ${BRIEF_PATH}`);

  const criticalTotal = countBySeverity(lintFindings, 'critical') + countBySeverity(llmFindings, 'critical');
  const warnTotal     = countBySeverity(lintFindings, 'warn')     + countBySeverity(llmFindings, 'warn');

  console.log(`\n📋 QA 리포트 작성: ${QA_PATH}`);
  console.log(`   critical: ${criticalTotal} | warn: ${warnTotal}`);
  // ■ 편집자 확인 후 통과(override) ★
  // 2026-12호는 수정·재실행을 4번 했는데 LLM 교차검증이 돌 때마다 새 critical을
  // 2건씩 찾아냈다(표본이 매번 달라서). 기계 린트는 매번 0건이었다. 사람이 끝까지
  // 막혀 있지 않도록, 수동 실행(workflow_dispatch)에서 editor_override=true 를 주면
  // LLM critical 만 통과시킨다. 기계 린트 critical(금지 어미·표기 혼용 등)은 결정적이고
  // 고치기 쉬우므로 override 로도 통과시키지 않는다. 판정 기록은 qa-report 에 남긴다.
  const lintCritical = countBySeverity(lintFindings, 'critical');
  const llmCritical  = countBySeverity(llmFindings, 'critical');
  const override     = process.env.QA_EDITOR_OVERRIDE === 'true';
  if (criticalTotal > 0 && override && lintCritical === 0) {
    fs.appendFileSync(QA_PATH,
      `\n## 편집자 확인 후 발행 (override)\n\n` +
      `- 기계 린트 critical 0건, LLM 교차검증 critical ${llmCritical}건을 편집자가 확인 후 발행 승인.\n` +
      `- 실행 시각: ${generatedAt}\n`, 'utf-8');
    console.log(`⚠️  편집자 override — LLM critical ${llmCritical}건 확인 후 발행 진행`);
    process.exit(0);
  }
  if (criticalTotal > 0 && override) {
    console.log(`❌ override 불가 — 기계 린트 critical ${lintCritical}건은 먼저 고쳐야 함`);
  }
  console.log(criticalTotal > 0 ? '❌ 발행 보류' : '✅ 발행 가능');

  process.exit(criticalTotal > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('❌ verify-report.js 실패:', err.message);
  process.exit(1);
});
