-- どのマイグレーションまで適用されているかを確かめる。
-- Supabase の SQL Editor に貼って実行する。読むだけで、何も変更しない。
--
-- 1行だけ返る。false の項目が、まだ当てていないマイグレーション。
-- 2026-09-23 に statement_months_back（6番）が未適用だと分かったのがきっかけ。
-- 列が無いと Supabase の select がエラーになるが、アプリ側は空扱いで進むため、
-- 未取込リマインドが黙って動かなくなっていた。**取り込み漏れは取り返せない**ので、
-- 迷ったらこれで確かめる。

with col as (
  select column_name from information_schema.columns
   where table_schema = 'public' and table_name = 'accounts'
)
select
  to_regclass('public.transactions')     is not null            as "01_init",
  (select count(*) > 0 from accounts)                           as "02_seed",
  to_regclass('public.account_balances') is not null            as "03_balances",
  exists(select 1 from col where column_name = 'opening_balance')        as "04_import",
  to_regclass('public.import_coverage')  is not null            as "04_coverage",
  exists(select 1 from rules where pattern = 'カード' and channel = 'cash') as "05_yucho_rules",
  exists(select 1 from col where column_name = 'statement_months_back')  as "06_statement_window",
  to_regclass('public.email_messages')   is not null            as "07_email_ingest",
  exists(select 1 from col where column_name = 'card_patterns')          as "0923_02_vpass",
  exists(select 1 from rules where pattern = 'エルピオ')         as "0923_03_vpass_rules",
  to_regclass('public.card_statements') is not null            as "0927_01_card_statements",
  exists(select 1 from rules where pattern = 'MACHICON')         as "0927_02_classify_pending",
  exists(select 1 from accounts where '京銀ダイレクト' = any(card_patterns)) as "0927_03_kyoto_email",
  exists(select 1 from accounts where '楽天カード' = any(card_patterns)) as "0927_07_rakuten_email",
  -- 引落がAmazonカードに付いていれば true（9/28 160,051円）
  exists(select 1 from transactions t join accounts a on a.id = t.to_account_id
          where a.name = 'Amazonカード' and t.type = 'transfer')     as "1015_01_smbc_payments",
  exists(select 1 from accounts where 'PAYPAYカード' = any(card_patterns)) as "1017_01_paypaycard_email",
  -- 決まり文句から覚えたルールが残っていなければ true
  not exists(select 1 from rules where pattern like '%加盟店%')   as "1103_01_placeholder_rules",
  -- 月末に取引の無い銀行CSVが、まだ月の途中までの扱いなら false
  not exists(select 1 from import_batches b join accounts a on a.id = b.account_id
              where a.type = 'bank' and b.filename ~ '^(ny)?\d{8}'
                and b.period_to < least(
                      to_date(substring(b.filename from '^(?:ny)?(\d{8})'), 'YYYYMMDD') - 1,
                      (date_trunc('month', b.period_to) + interval '1 month - 1 day')::date)
                and (b.filename ~ '^ny\d{14}' or b.filename ~ '^\d{12}_\d+'))
                                                                   as "1202_01_coverage_download_date",
  -- true なら 0923_02 が途中で止まっている（本来は消える列）
  exists(select 1 from col where column_name = 'email_card_pattern')     as "旧列が残っている";
