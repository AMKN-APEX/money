-- 銀行CSVの取込済み期間を、ダウンロード前日まで伸ばす（2026-12-02 本人の指摘）
-- 何度実行しても同じ結果になる。
--
-- 取込履歴の period_to は「CSVの最後の明細の日付」だった。11/25 以降に取引が無いと、
-- 12/1 に取ったCSVを取り込んでも11月が途中までに見え、「取り込んでいない月があります」が
-- 出続けていた。取込時は src/lib/import-window.ts の completeThrough で伸ばすようにしたので、
-- ここでは取込済みの履歴を同じ規則で直す。
--
-- ダウンロード日はファイル名から取る（同じファイルは取り込み直せないため）。
--   京都銀行 … ny20261201093015.csv   → 2026-12-01
--   ゆうちょ … 202612010931_01.csv     → 2026-12-01（先頭8桁が出力日）
-- 伸ばすのは最後の明細と同じ月の末日まで（期間を絞ったCSVで先の月まで埋めないため）。

with src as (
  select b.id,
         b.period_to,
         to_date(substring(b.filename from '^(?:ny)?(\d{8})'), 'YYYYMMDD') - 1 as day_before,
         (date_trunc('month', b.period_to) + interval '1 month - 1 day')::date as month_end
    from import_batches b
    join accounts a on a.id = b.account_id
   where a.type = 'bank'
     and b.period_to is not null
     and (b.filename ~ '^ny\d{14}' or b.filename ~ '^\d{12}_\d+')
)
update import_batches b
   set period_to = least(src.day_before, src.month_end)
  from src
 where b.id = src.id
   and least(src.day_before, src.month_end) > src.period_to;
