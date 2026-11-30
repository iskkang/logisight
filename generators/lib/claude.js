'use strict';
// Claude(Anthropic) wrapper — 품질 민감 생성 경로 전용 (월간 리포트 본문·주간 리포트·맺음말).
// 대량 반복 작업(일간 큐레이션·번역·태깅)은 generators/lib/deepseek.js 유지 — 2026-07 하이브리드 정책.
// callDeepSeek와 동일한 반환·호출 형태를 유지해 호출부 스왑이 1줄이 되게 한다.
//
// Usage: const msg = await callClaude({ system, messages, max_tokens });
//        const text = msg.content[0].text;
//        const obj = await callClaudeJson({ system, messages, max_tokens, debugPrefix });

const fs = require('fs');
const path = require('path');

if (!process.env.ANTHROPIC_API_KEY) {
  require('dotenv').config({ path: path.resolve(__dirname, '../../.env.local') });
}

// claude-sonnet-5: adaptive thinking 기본 — max_tokens가 (thinking + 본문)을 함께 캡하므로
// 호출부는 구 비추론 예산보다 여유 있게 잡을 것 (JSON 4k 작업이면 8k 권장).
const MODEL = () => process.env.CLAUDE_MODEL || 'claude-sonnet-5';

let _client = null;
function client() {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY 미설정');
  if (!_client) {
    const Anthropic = require('@anthropic-ai/sdk');
    _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return _client;
}

/**
 * @param {string} [model] 호출부별 모델. 안 주면 CLAUDE_MODEL 또는 sonnet.
 *   일본 월간 리포트 본문은 opus를 쓴다 — 아래 WRITER_MODEL 주석 참고.
 */
/**
 * 한 호출의 상한. 실측으로 본문 생성(16k 예산)이 21초다.
 *
 * 상한이 없으면 소켓이 매달렸을 때 무한정 기다린다. 2026-08-05 실행이
 * 18시간 걸린 적이 있는데 원인은 PC 절전이었다 — 코드 문제는 아니었지만,
 * 네트워크가 끊겨도 증상이 같다. 밤새 돌려놓고 아침에 "안 끝났네"가 되지
 * 않도록 상한을 둔다. 넉넉히 잡아 정상 호출은 걸리지 않는다.
 */
const CALL_TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || 180000);

/**
 * 긴 system 프롬프트에 캐시 중단점을 건다.
 *
 * 일본판 작성 호출은 STYLE.ja.md(13,624자)와 SEO 가이드를 system에 매번 다시 보낸다.
 * 한 호에 작성 15회·검수 15회가 같은 내용을 되보내고 있었다 — 2026-10호 실측.
 * 캐시 읽기는 입력 요금의 10%다.
 *
 * 짧은 프롬프트는 최소 캐시 길이(sonnet 1024토큰)에 못 미쳐 캐시가 걸리지 않고
 * 쓰기 비용(1.25배)만 날 수 있으므로 충분히 길 때만 건다. 호출부가 블록 배열을
 * 직접 주면 손대지 않는다 — 중단점을 직접 잡았다는 뜻이다.
 */
const CACHE_MIN_CHARS = Number(process.env.CLAUDE_CACHE_MIN_CHARS || 6000);

function systemParam(system) {
  if (!system) return {};
  if (typeof system !== 'string') return { system };
  if (system.length < CACHE_MIN_CHARS) return { system };
  return { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] };
}

/**
 * 사용량 집계.
 *
 * res.usage는 전부터 돌려주고 있었지만 호출부가 아무도 읽지 않아, 한 호에 토큰이
 * 얼마 드는지 아무도 몰랐다. 추정으로 예산을 조절하다 2026-10호 ocean이 빈 본문을
 * 냈다. 호출부를 고치지 않아도 되게 래퍼가 모아 둔다. label을 주면 그 단위로 쪼갠다.
 */
const _usage = new Map();

function recordUsage(label, u) {
  if (!u) return;
  const key = label || '(label 없음)';
  const a = _usage.get(key) || { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  a.calls += 1;
  a.input += u.input_tokens || 0;
  a.output += u.output_tokens || 0;
  a.cacheWrite += u.cache_creation_input_tokens || 0;
  a.cacheRead += u.cache_read_input_tokens || 0;
  _usage.set(key, a);
}

function usageTotals() {
  const total = { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  for (const a of _usage.values()) {
    for (const k of Object.keys(total)) total[k] += a[k];
  }
  return { byLabel: Object.fromEntries(_usage), total };
}

function resetUsage() { _usage.clear(); }

/** 실행 끝에 한 번 찍는다. 캐시 적중이 0이면 캐싱이 안 걸린 것이다. */
function printUsage(title = 'Claude 사용량') {
  const { byLabel, total } = usageTotals();
  if (total.calls === 0) return;
  const n = (v) => v.toLocaleString('en-US');
  const rows = Object.entries(byLabel)
    .sort((a, b) => (b[1].input + b[1].cacheRead + b[1].output) - (a[1].input + a[1].cacheRead + a[1].output));
  const w = Math.max(14, ...rows.map(([k]) => k.length));
  console.log(`\n📊 ${title}`);
  console.log(`   ${'label'.padEnd(w)} ${'호출'.padStart(5)} ${'입력'.padStart(9)} ${'캐시생성'.padStart(9)} ${'캐시적중'.padStart(9)} ${'출력'.padStart(9)}`);
  for (const [k, a] of rows) {
    console.log(`   ${k.padEnd(w)} ${String(a.calls).padStart(6)} ${n(a.input).padStart(10)} ${n(a.cacheWrite).padStart(12)} ${n(a.cacheRead).padStart(12)} ${n(a.output).padStart(10)}`);
  }
  console.log(`   ${'합계'.padEnd(w)} ${String(total.calls).padStart(6)} ${n(total.input).padStart(10)} ${n(total.cacheWrite).padStart(12)} ${n(total.cacheRead).padStart(12)} ${n(total.output).padStart(10)}`);
  const cacheable = total.cacheRead + total.cacheWrite;
  if (cacheable > 0) {
    console.log(`   캐시 적중률 ${Math.round((total.cacheRead / cacheable) * 100)}% — 캐시 읽기는 입력 요금의 10%다`);
  }
}

async function callClaude({ system, messages, max_tokens = 8192, model, label }) {
  const res = await client().messages.create({
    model: model || MODEL(),
    max_tokens,
    ...systemParam(system),
    messages,
  }, { timeout: CALL_TIMEOUT_MS });
  recordUsage(label, res.usage);
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  return { content: [{ type: 'text', text }], usage: res.usage, stop_reason: res.stop_reason };
}

// JSON 전용 래퍼: 호출 → extractJson → 실패 시 1회 재시도 → 최종 실패 시 전체 덤프 (deepseek.js와 동일 계약)
async function callClaudeJson({ system, messages, max_tokens = 8192, debugPrefix = 'claude', model, label }) {
  const { extractJson } = require('./parse-json');

  async function attempt(msgs) {
    const msg = await callClaude({ system, messages: msgs, max_tokens, model, label });
    return msg.content[0].text.trim();
  }

  let raw = '';
  try {
    raw = await attempt(messages);
    return extractJson(raw);
  } catch (_firstErr) {
    const retryMessages = [
      ...messages,
      { role: 'assistant', content: raw || '(빈 응답)' },
      { role: 'user', content: '이전 응답이 잘리거나 형식이 맞지 않았습니다. 반드시 완결된 단일 JSON 객체로만, 더 간결하게 응답해 주세요.' },
    ];
    try {
      // 간격 없이 다시 부르면 일시적 빈 응답이 그대로 또 빈 응답으로 온다.
      // 2026-06 일본판 재생성이 그렇게 두 번 연속 비어 죽었고, 15분치 호출이 버려졌다.
      await new Promise((r) => setTimeout(r, 2000));
      raw = await attempt(retryMessages);
      return extractJson(raw);
    } catch (finalErr) {
      const dumpFile = path.resolve(process.cwd(), `debug-${debugPrefix}-${Date.now()}.json`);
      try { fs.writeFileSync(dumpFile, raw, 'utf-8'); } catch (_) {}
      console.error(`❌ JSON 추출 실패 — 원본 전체를 ${path.basename(dumpFile)} 에 저장함 (length=${raw.length})`);
      console.error('❌ 앞 500자:', raw.slice(0, 500));
      throw new Error(`Claude 응답에서 JSON 추출 실패: ${finalErr.message}`);
    }
  }
}

module.exports = { callClaude, callClaudeJson, usageTotals, printUsage, resetUsage };
