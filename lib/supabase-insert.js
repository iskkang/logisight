// scripts/lib/supabase-insert.js
// maritime_news INSERT 헬퍼 (CJS, generate-article-*.js에서 require)
// 환경변수: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

'use strict';

const ws = require('ws');
globalThis.WebSocket = ws;

const { createClient } = require('@supabase/supabase-js');
const fs   = require('fs');
const path = require('path');
const { normalizeMarkdownBody, sanitizeImageUrl } = require('../generators/web/lib/news-pipeline');

// .env.local 파일에서 환경변수를 로드 (dotenv 불필요)
function loadEnvLocal() {
  const envPath = path.resolve(__dirname, '../../.env.local');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].trim();
    }
  }
}
loadEnvLocal();

const SUPABASE_URL  = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const SERVICE_KEY   = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

// frontmatter 이후 본문 추출
function extractContent(md) {
  const m = md.match(/^---[\s\S]*?---\s*([\s\S]*)$/);
  return m ? m[1].trim() : md.trim();
}

// canonicalUrl에서 slug 추출 (/article/{slug})
function extractSlug(url) {
  if (!url) return null;
  const m = url.match(/\/article\/([^/?#]+)/);
  return m ? m[1] : null;
}

// YAML frontmatter 값 추출
function extractFm(md, key) {
  const re = new RegExp(`^${key}:\\s*["']?(.+?)["']?\\s*$`, 'm');
  const m = md.match(re);
  return m ? m[1].trim() : null;
}

// YAML tags 배열 추출: tags: ["a", "b"]
function extractTags(md) {
  const m = md.match(/^tags:\s*\[(.+?)\]/m);
  if (!m) return [];
  return m[1].split(',').map(t => t.trim().replace(/['"]/g, ''));
}

// 키워드 기반 카테고리 분류
const CLASSIFY_RULES = [
  { pattern: /선박|해운|컨테이너|운임|선사|TEU|항로|해상|선적|물동량/i, category: '해상' },
  { pattern: /항공|화물기|공항|air cargo|flight|AWB/i,                   category: '항공' },
  { pattern: /철도|TCR|TSR|열차|rail|train|유라시아|코리도/i,             category: '철도' },
  { pattern: /포워더|창고|3PL|공급망|SCM|logistics/i,                     category: '물류' },
  { pattern: /관세|수출|수입|FTA|무역|통관|HS코드|CBAM|ETS|제재/i,         category: '무역' },
];

function classifyCategory(title, summary) {
  const text = `${title} ${summary ?? ''}`;
  for (const rule of CLASSIFY_RULES) {
    if (rule.pattern.test(text)) return rule.category;
  }
  return '물류';
}

/**
 * 생성된 기사를 maritime_news에 upsert.
 * @param {object} opts
 * @param {string} opts.markdownContent  - 전체 마크다운 (frontmatter 포함)
 * @param {string} opts.canonicalUrl     - 기사 고유 URL (slug 기반)
 * @param {string} opts.agentType        - 'shipping' | 'corp' | 'brief'
 * @param {string} [opts.generatedBy]    - 우리 AI 가 정리한 글이면 'Logisight AI'.
 *                                       모델명을 넣지 않는다 —— 독자에게 필요한 건 책임 주체지
 *                                       어느 모델을 썼는지가 아니다. 사람이 쓴 글이면 넘기지 않는다.
 * @param {string} [opts.defaultCategory]
 * @param {string} [opts.forcedCategory] - 지정 시 frontmatter·classifyCategory 무시
 */
async function insertArticle({
  markdownContent,
  canonicalUrl,
  sourceUrl,
  sourceName,
  publishedAt,
  agentType,
  generatedBy,
  defaultCategory,
  forcedCategory,
}) {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.warn('⚠️ [supabase-insert] SUPABASE 환경변수 없음 — maritime_news INSERT 스킵');
    return null;
  }

  const title    = extractFm(markdownContent, 'title');
  const subtitle = extractFm(markdownContent, 'subtitle');
  const imageUrl = sanitizeImageUrl(extractFm(markdownContent, 'image_url'));
  const imageSource = extractFm(markdownContent, 'image_source');
  const imageCredit = extractFm(markdownContent, 'image_credit');
  const tags     = extractTags(markdownContent);

  // maritime_news category 값은 해상|항공|철도|물류|무역으로 제한
  const VALID_CATEGORIES = ['해상', '항공', '철도', '물류', '무역'];
  const normalizedCategory = forcedCategory
    || (() => {
      const raw = extractFm(markdownContent, 'category') || defaultCategory
        || classifyCategory(title ?? '', subtitle ?? '');
      return VALID_CATEGORIES.includes(raw) ? raw : classifyCategory(title ?? '', subtitle ?? '');
    })();

  if (!title) {
    console.warn('⚠️ [supabase-insert] frontmatter에서 title 추출 실패');
    return null;
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY, {
    realtime: { enabled: false },
  });
  const row = {
    title,
    summary: subtitle ?? null,
    url: sourceUrl || canonicalUrl,
    source: sourceName || 'Logisight',
    lang: 'ko',
    category: normalizedCategory,
    agent_type: agentType,
    tags: tags.length ? tags : null,
    slug: extractSlug(canonicalUrl),
    content: normalizeMarkdownBody(extractContent(markdownContent), {
      title,
      summary: subtitle,
      imageUrl,
      imageCredit,
    }),
    is_hero: false,
    fetched_at: new Date().toISOString(),
  };
  // 표기는 지우는 게 아니라 붙이는 것으로 한다. 값이 없으면 열을 만들지 않는다 —
  // 빈 문자열을 넣으면 "AI가 썼는데 모델을 모른다"와 "사람이 썼다"가 같아진다.
  if (generatedBy) row.generated_by = generatedBy;
  if (publishedAt) row.published_at = publishedAt;
  if (imageUrl) row.image_url = imageUrl;
  if (imageSource) row.image_source = imageSource;
  if (imageCredit) row.image_credit = imageCredit;

  // 충돌 키는 (url, lang) 이다. url 단독이 아니다.
  // 2026-08-06 마이그레이션(supabase/migrations/20260806000001)이 url 전체 유니크를 떼고
  // maritime_news_url_lang_key unique (url, lang) 을 달았다 — 같은 기사를 언어별로 따로
  // 두기 위해서다. 'url' 로 두면 "there is no unique or exclusion constraint matching the
  // ON CONFLICT specification"(42P10)으로 매번 거절당한다.
  // 그 정리에서 이 파일만 빠져 있었다: 데일리 브리프는 기사 생성까지 성공하고 적재만
  // 실패했는데, 아래에서 에러를 삼킨 채 null 을 돌려주는 탓에 워크플로는 초록불이었다.
  // maritime_news 에 쓰는 다른 경로도 모두 'url,lang' 을 쓴다
  // (generators/web/publish-curated-to-site.js, generators/web/publish-rail-eurasia.js,
  //  generators/jp-news/translate.js, collectors/utils/news_enrichment.ts).
  // 이 함수는 lang 을 'ko' 로 고정하므로 일본어(ja) 행은 건드리지 않는다.
  const { data, error } = await supabase
    .from('maritime_news')
    .upsert(row, { onConflict: 'url,lang', ignoreDuplicates: false })
    .select('id')
    .maybeSingle();

  if (error) {
    // ::error:: 는 GitHub Actions 주석이라 런 요약에 빨간 줄로 남는다.
    // 종료코드는 일부러 건드리지 않는다 — 이 단계 뒤에 같은 실행에서 돌아야 하는
    // publish:curated / publish:rail-eurasia 가 있다.
    console.error('::error::[supabase-insert] maritime_news upsert 실패:', error.message);
    return null;
  }

  const insertedId = data?.id ?? null;
  console.log(`✅ maritime_news 저장 완료 (id: ${insertedId})`);
  return insertedId;
}

module.exports = { insertArticle, classifyCategory };
