'use strict';
// generators/jp-report/factsheet.js
// 팩트시트의 월별 보관본과 조회.
//
// ■ 왜 필요한가
// content/drafts/jp-factsheet.json 은 "가장 최근에 수집한" 한 벌뿐이었고,
// 조립·PDF·발행이 전부 이 파일을 요청한 월과 무관하게 읽었다. 그래서 지난 달
// 리포트를 다시 조립하면 이번 달 차트와 표가 실렸다. 2026-08·09호를 끝내
// 발행하지 못하고 건너뛴 이유가 이것이다.
//
// ■ 어떻게 고치나
// 수집할 때마다 jp-factsheet-<월>.json 으로 사본을 남기고, 조회는 요청한 월의
// 보관본을 먼저 찾는다. 최신 파일(jp-factsheet.json)은 그대로 둔다 — 월을 주지
// 않고 돌리는 기존 사용법과 워크플로의 커밋 목록을 깨지 않는다.
//
// ■ 보관본이 없는 달은 던진다
// 옛 회차를 재조립하려는데 보관본이 없으면, 최신 팩트시트로 조용히 그리는 것보다
// 멈추는 게 낫다. 조용히 틀린 PDF 는 그대로 발행되고, 발행된 뒤에는 어느 수치가
// 어느 달인지 아무도 구분할 수 없다. 2026-10호 이전 회차가 여기에 걸린다.

const fs = require('fs');
const path = require('path');

const DRAFTS = path.resolve(__dirname, '../../content/drafts');
const LATEST = path.join(DRAFTS, 'jp-factsheet.json');

const archiveFile = (period) => path.join(DRAFTS, `jp-factsheet-${period}.json`);

/** 수집 직후 호출한다. 최신 파일과 별개로 월별 사본을 남긴다. */
function archive(factsheet) {
  const f = archiveFile(factsheet.generatedFor);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(factsheet, null, 2), 'utf8');
  return f;
}

/**
 * 그 월의 팩트시트를 읽는다.
 *
 * @param {string} [period] --period 인자. 없으면 최신 팩트시트의 기준월을 쓴다.
 * @returns {{factsheet: object, period: string, source: string, archived: boolean}}
 */
function load(period) {
  if (period && fs.existsSync(archiveFile(period))) {
    const f = archiveFile(period);
    return {
      factsheet: JSON.parse(fs.readFileSync(f, 'utf8')),
      period: String(period),
      source: f,
      archived: true,
    };
  }

  if (!fs.existsSync(LATEST)) {
    throw new Error(`팩트시트 없음: ${LATEST} (jp:factsheet 를 먼저 실행)`);
  }
  const latest = JSON.parse(fs.readFileSync(LATEST, 'utf8'));

  if (period && String(latest.generatedFor) !== String(period)) {
    throw new Error(
      `${period} 팩트시트 보관본이 없다: ${archiveFile(period)}\n`
      + `   최신 팩트시트는 ${latest.generatedFor} 분이다. 이걸로 ${period} 를 조립하면\n`
      + `   ${latest.generatedFor} 수치의 차트·표가 실린다. 그래서 멈춘다.\n`
      + `   ${period} 를 다시 만들려면 그 달 팩트시트를 복원해 위 경로에 두고 다시 실행한다.`,
    );
  }

  return {
    factsheet: latest,
    period: String(latest.generatedFor),
    source: LATEST,
    archived: false,
  };
}

module.exports = { DRAFTS, LATEST, archiveFile, archive, load };
