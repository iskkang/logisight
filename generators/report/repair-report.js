'use strict';
// generators/report/repair-report.js
// 초안 단계 자동 수정 — verify-report.js 가 남긴 critical 만 해당 문장 단위로 고친다.
//
// ■ 왜 있나 ★
// 2026-12호는 3일 초안 QA 에서 이미 critical 이 찍혔는데, 그 브리프를 보고 고치는 단계가
// 없었다. 6일 발행에서 같은 검사가 다시 막혔고, 사람이 다섯 번 고쳐 돌렸다. 고친 내용은
// 전부 "출처 없는 수치 삭제·출처 명시·단정 완화·잡보 꼭지 삭제" 수준이었다 —— 그 일을
// 초안 직후 자동으로 한다. 발행일은 확인만 한다.
//
// ■ 안전장치
// - 섹션 전체를 다시 쓰지 않는다. 모델은 {old,new} 치환 목록만 내고, old 가 섹션 파일에
//   정확히 한 번 있을 때만 적용한다(부분 재생성 금지 원칙 — 데이터 빈티지가 갈린다).
// - new 에 old·생성 원천·근거 스냅샷 어디에도 없는 숫자가 있으면 그 치환은 버린다.
//
// 사용법: node generators/report/repair-report.js --month=YYYY-MM
// exit 0 = 하나 이상 고침 | exit 3 = 고칠 critical 없음/적용 0건 | exit 1 = 오류

const fs   = require('fs');
const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../../.env.local') });

const { resolveMonth } = require('./lib/report-month');
const { extractNumbers } = require('./lib/report-lint');
const { loadGrounding } = require('./lib/derived-grounding');
const { parseFrontmatter } = require('./lib/section-runner');
const SECTIONS = require('./sections.config');

const MONTH    = resolveMonth(process.argv.slice(2), new Date());
const SEC_DIR  = path.resolve(__dirname, `../../content/monthly-report/${MONTH}`);
const FINDINGS = path.join(SEC_DIR, 'qa-findings.json');
const STYLE    = path.resolve(__dirname, 'MONTHLY_REPORT_STYLE.md');

const SYSTEM = `너는 Logisight 월간 리포트의 발행 전 교정 편집자다. 검증자가 지적한 문제만 최소한으로 고친다.

규칙:
1. 지적된 문장만 고친다. 다른 문장·제목·표 행·[[STATS]]·[[CHART]] 마커는 건드리지 않는다.
2. 근거 없는 수치는 지운다. [생성 원천]에 그 수치가 있으면 지우지 말고 문장 안에 출처(매체·기관명)를 밝힌다.
   고유명사(지명·기업·노선명)는 원천과 다르게 바꾸지 않는다.
3. 새 수치를 만들지 않는다. 계산·환산·추정 수치도 넣지 않는다.
4. 방향·범위·비교 기준 오류는 표와 원천에 맞게 고치거나, 맞출 수 없으면 단정을 낮춘다("(추정)" 등).
5. 잡보(계약 11조) 지적은 그 꼭지를 통째로 지울 수 있다 — 소제목 줄부터 다음 소제목 직전까지를 old 로, new 는 빈 문자열.
6. 종결은 명사형(예: "~반복된다." → "~반복."). 경어체·평서체 금지.
7. 고친 문장이 앞뒤 문장과 모순되면 그 연결 문장도 함께 고친다.

출력: JSON 배열만. [{"old":"섹션 원문에서 그대로 복사한 구간","new":"바꿀 내용"}]
old 는 섹션 원문에 정확히 한 번 나오는 구간이어야 한다(문장 단위 이상으로 넉넉히). 설명·코드펜스 없이.`;

function loadSectionFile(id) {
  const f = path.join(SEC_DIR, `${id}.md`);
  if (!fs.existsSync(f)) return null;
  return { file: f, raw: fs.readFileSync(f, 'utf-8') };
}

// 기계 린트 finding 은 섹션 정보가 없다 —— 발췌로 섹션 파일을 찾는다.
function locateSection(excerpt) {
  const probe = String(excerpt || '').replace(/^\[[^\]]*\]\s*/, '').replace(/…/g, '').trim().slice(0, 30);
  if (!probe) return null;
  for (const s of SECTIONS) {
    const sec = loadSectionFile(s.id);
    if (sec && sec.raw.includes(probe)) return s.id;
  }
  return null;
}

function parseJsonArray(text) {
  let s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a === -1 || b <= a) return null;
  try { const v = JSON.parse(s.slice(a, b + 1)); return Array.isArray(v) ? v : null; } catch (_) { return null; }
}

async function main() {
  if (!fs.existsSync(FINDINGS)) { console.error(`❌ ${FINDINGS} 없음 — verify-report.js 를 먼저 실행`); process.exit(1); }
  if (!process.env.ANTHROPIC_API_KEY) { console.error('❌ ANTHROPIC_API_KEY 없음'); process.exit(1); }
  const { lint = [], llm = [] } = JSON.parse(fs.readFileSync(FINDINGS, 'utf-8'));

  const bySection = {};
  const add = (id, f) => { if (id) (bySection[id] = bySection[id] || []).push(f); };
  for (const f of llm.filter(x => x.severity === 'critical')) add(f.section, `- [${f.rule}] "${f.claim}" — ${f.why}`);
  for (const f of lint.filter(x => x.severity === 'critical')) add(locateSection(f.excerpt), `- [${f.rule}] ${f.excerpt}`);

  const ids = Object.keys(bySection);
  if (!ids.length) { console.log('고칠 critical 없음'); process.exit(3); }

  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const contract = (fs.readFileSync(STYLE, 'utf-8').replace(/\r\n/g, '\n').match(/## ★ 품질 계약[\s\S]*?(?=\n---\n)/) || [''])[0];
  const grounding = loadGrounding(MONTH) || '';
  let applied = 0;

  for (const id of ids) {
    const sec = loadSectionFile(id);
    if (!sec) { console.warn(`⚠️  [${id}] 섹션 파일 없음 — 건너뜀`); continue; }
    // 생성 원천이 없는 섹션은 고치지 않는다 ★
    // 원천 없이 돌린 2026-12호 시험에서 모델은 대조할 근거가 없으니 지적된 수치를 거의 다
    // 지웠고, 한 곳은 '쑤이펀허 동부통로'를 '중앙아시아 통로'로 바꿔 사실을 틀리게 만들었다.
    // 원천이 있어야 '지울지·출처를 밝힐지'를 가릴 수 있다. 없으면 사람에게 넘긴다.
    const srcFile = path.join(SEC_DIR, `sources-${id}.md`);
    if (!fs.existsSync(srcFile)) { console.warn(`⚠️  [${id}] 생성 원천(sources-${id}.md) 없음 — 자동 수정 안 함, 에디터 확인`); continue; }
    const sources = fs.readFileSync(srcFile, 'utf-8');
    const { body } = parseFrontmatter(sec.raw);

    const user = [
      `[지적 사항 — ${id}]\n${bySection[id].join('\n')}`,
      `[섹션 원문]\n${body}`,
      `[생성 원천 — 생성 시 모델이 받은 기사·데이터]\n${sources}`,
      grounding ? `[근거 스냅샷]\n${grounding}` : '',
    ].filter(Boolean).join('\n\n---\n\n');

    const res = await client.messages.create({
      model: 'claude-sonnet-5', max_tokens: 32000,
      system: `${contract}\n\n---\n\n${SYSTEM}`,
      messages: [{ role: 'user', content: user }],
    });
    const edits = parseJsonArray(res.content.filter(b => b.type === 'text').map(b => b.text).join('\n'));
    if (!edits) { console.warn(`⚠️  [${id}] 수정안 파싱 실패 — 건너뜀`); continue; }

    const allowed = new Set([...extractNumbers(sources), ...extractNumbers(grounding)]);
    let text = sec.raw, n = 0;
    for (const e of edits) {
      if (typeof e.old !== 'string' || typeof e.new !== 'string' || !e.old) continue;
      if (text.split(e.old).length !== 2) { console.warn(`   ✗ [${id}] old 가 정확히 1회 아님 — 버림: ${e.old.slice(0, 40)}`); continue; }
      const oldNums = new Set(extractNumbers(e.old));
      const invented = extractNumbers(e.new).filter(x => !oldNums.has(x) && !allowed.has(x));
      if (invented.length) { console.warn(`   ✗ [${id}] 새 수치 ${invented.join(',')} — 버림`); continue; }
      text = text.replace(e.old, e.new);
      n++;
    }
    if (n) {
      fs.writeFileSync(sec.file, text, 'utf-8');
      console.log(`✅ [${id}] ${n}/${edits.length}건 적용 (지적 ${bySection[id].length}건)`);
      applied += n;
    } else {
      console.warn(`⚠️  [${id}] 적용된 수정 없음`);
    }
  }

  console.log(`\n총 ${applied}건 수정. 다음: assemble --force --keep-grounding → verify-report.js`);
  process.exit(applied ? 0 : 3);
}

main().catch(e => { console.error('❌ repair-report.js 실패:', e.message); process.exit(1); });
