/**
 * 「いつまでにCSVを取らないとデータが消えるか」の計算。
 * 設計 docs/design.md 9.4。
 *
 * 照会可能期間は金融機関ごとに違う。
 *   京都銀行  … 前々月まで（当月を含めて3ヶ月）→ monthsBack = 2
 *   ゆうちょ  … 先月まで（当月を含めて2ヶ月）  → monthsBack = 1
 *
 * ある月 M の明細は「M の monthsBack ヶ月後の末日」を過ぎると取得できなくなる。
 * 例: monthsBack = 1 なら、8月分は9月末を過ぎると永久に取れない。
 */

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function addMonths(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function lastDayOf(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return `${ym}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/** カードの前月分の確定明細が出そろう日。三井住友・楽天・PayPayカードは月末締めで10〜12日ごろ確定 */
export const CARD_STATEMENT_READY_DAY = 15;

function prevDay(date: string): string {
  const d = new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000);
  return d.toISOString().slice(0, 10);
}

/**
 * 銀行CSVが「どの日まで漏れなく入っているか」。
 *
 * 最後の明細の日付だけを見ると、11/25 以降に取引が無い月は、12/1 に取ったCSVでも
 * 11月が途中までに見えて「未取込」と出続けてしまう。ダウンロード前日までは
 * 取引が無かったと確かめられているので、そこまで伸ばす。
 *
 * ただし伸ばすのは最後の明細と同じ月の末日まで。京都銀行は期間を指定して落とせるため、
 * 10月までに絞ったCSVを12月に取ったとき、11月まで埋まったことにしてしまわないように。
 * 丸1ヶ月取引の無い月は未取込のまま残るが、取り逃しよりは確かめ直すほうが安全
 */
export function completeThrough(lastDate: string, downloadedOn: string | null | undefined): string {
  if (!downloadedOn) return lastDate;
  const upTo = [prevDay(downloadedOn), lastDayOf(monthOf(lastDate))].sort()[0];
  return upTo > lastDate ? upTo : lastDate;
}

export type MissingMonth = {
  /** YYYY-MM */
  ym: string;
  /** この日を過ぎると取得できなくなる */
  deadline: string;
  /** 残り日数。0 なら今日が最終日 */
  daysLeft: number;
};

/**
 * 未取込の月を、取得期限つきで洗い出す。
 *
 * - 対象は「取得可能な最古の月」から「先月」まで。今月はまだ終わっていないので含めない
 * - すでに取得できなくなった月は諦めるしかないので出さない
 * - coveredTo がその月の末日でなければ、その月は取り直す対象にする
 * - ただし monthClosed のとき（カード）は、coveredTo の月を末日まで取込済みとみなす。
 *   カードの確定明細は締め日までの利用がすべて入った1枚なので、最後の利用が
 *   8/28 でも 8/29〜31 は「使っていない」だけで取り逃しではない
 */
export function missingMonths(opts: {
  today: string;
  /** 取込済みの最終日。未取込なら null */
  coveredTo: string | null;
  monthsBack: number;
  monthClosed?: boolean;
}): MissingMonth[] {
  const thisMonth = monthOf(opts.today);
  const lastMonth = addMonths(thisMonth, -1);
  const oldestAvailable = addMonths(thisMonth, -opts.monthsBack);

  let start: string;
  if (opts.coveredTo === null) {
    start = oldestAvailable;
  } else {
    const covered = monthOf(opts.coveredTo);
    // その月の末日まで埋まっていれば次の月から、途中までなら同じ月をやり直す
    const wholeMonth = opts.monthClosed || opts.coveredTo >= lastDayOf(covered);
    start = wholeMonth ? addMonths(covered, 1) : covered;
    if (start < oldestAvailable) start = oldestAvailable;
  }

  // カードの先月分は、確定明細が出るまで取りようがない。月末締めの各社は10日前後に確定する。
  // 月初に「11月分を取り込んで」と出しても落とせないので、確定後まで待つ
  const newest =
    opts.monthClosed && Number(opts.today.slice(8, 10)) < CARD_STATEMENT_READY_DAY
      ? addMonths(lastMonth, -1)
      : lastMonth;

  const result: MissingMonth[] = [];
  for (let ym = start; ym <= newest; ym = addMonths(ym, 1)) {
    const deadline = lastDayOf(addMonths(ym, opts.monthsBack));
    result.push({ ym, deadline, daysLeft: daysBetween(opts.today, deadline) });
  }
  return result;
}

/** 2026-08 → 8月 */
export function monthLabel(ym: string): string {
  return `${Number(ym.slice(5, 7))}月`;
}
