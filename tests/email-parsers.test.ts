import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parserFor } from "../src/lib/parsers/email";
import { smbcEmailParser } from "../src/lib/parsers/email/smbc";
import { pocketcardEmailParser } from "../src/lib/parsers/email/pocketcard";
import { kyotoEmailParser } from "../src/lib/parsers/email/kyoto";
import { rakutenEmailParser } from "../src/lib/parsers/email/rakuten";
import { paypaycardEmailParser } from "../src/lib/parsers/email/paypaycard";
import { splitUsageKind, toDateTime, toYen } from "../src/lib/parsers/email/text";
import { isPlaceholderMerchant, normalizeMerchant } from "../src/lib/normalize";
import { classify, type Rule } from "../src/lib/rules";
import {
  findEmailMatch,
  keepsClassification,
  type EmailTransaction,
} from "../src/lib/merge-email";

const fixture = (name: string) => readFileSync(`tests/fixtures/${name}`, "utf8");

// ---------------------------------------------------------------- 共通処理

test("toYen は全角・カンマ付きの金額を読む", () => {
  assert.equal(toYen("6,525円"), 6525);
  assert.equal(toYen("１，２３４円".normalize("NFKC")), 1234);
  assert.equal(toYen("金額なし"), null);
  assert.equal(toYen(null), null);
});

test("toYen は通貨コード表記（海外加盟店）の円も読む", () => {
  assert.equal(toYen("880.00JPY"), 880);
  assert.equal(toYen("1,980 JPY"), 1980);
  // 円に端数は無い。円以外の通貨は円換算額が分からないので読まない
  assert.equal(toYen("880.50JPY"), null);
  assert.equal(toYen("12.99USD"), null);
});

test("toDateTime は秒の有無どちらでも読む", () => {
  assert.deepEqual(toDateTime("2026/09/23 16:51:00"), { date: "2026-09-23", time: "16:51:00" });
  assert.deepEqual(toDateTime("ご利用日時:2026/9/3 9:04"), { date: "2026-09-03", time: "09:04" });
  assert.equal(toDateTime("2026/13/40"), null);
});

test("splitUsageKind は行末の利用区分だけを切り離す", () => {
  assert.deepEqual(splitUsageKind("ユニクロ・GU・PLSTオンライン(買物)"), {
    name: "ユニクロ・GU・PLSTオンライン",
    kind: "買物",
  });
  // 店名の一部の括弧は残す（切ると CSV 側の摘要と一致しなくなる）
  assert.deepEqual(splitUsageKind("パナソニツク(カ"), { name: "パナソニツク(カ", kind: null });
});

test("差出人からパーサーを選ぶ", () => {
  assert.equal(parserFor("statement@vpass.ne.jp")?.id, "smbc");
  assert.equal(parserFor("三井住友カード <statement@vpass.ne.jp>")?.id, "smbc");
  assert.equal(parserFor("announce@pinf.pocketcard.co.jp")?.id, "pocketcard");
  assert.equal(parserFor("info@mail.rakuten-card.co.jp")?.id, "rakuten");
  assert.equal(parserFor("PayPayカード <info@mail.paypay-card.co.jp>")?.id, "paypaycard");
  // まだパーサーを書いていない差出人
  assert.equal(parserFor("info@paypay-corp.co.jp"), null);
  assert.equal(parserFor(null), null);
});

// ---------------------------------------------------------------- 三井住友カード

test("三井住友: 項目名が付いたプレーンテキスト版を読む（実物の形）", () => {
  const r = smbcEmailParser.parse(fixture("smbc-usage.txt"));

  assert.equal(r.kind, "usage");
  assert.equal(r.cardLabel, "三井住友カードデビュープラスVISA");
  assert.equal(r.usages.length, 1);

  const u = r.usages[0];
  assert.equal(u.date, "2026-09-23");
  assert.equal(u.time, "12:50");
  assert.equal(u.amount, 2200);
  // 全角は NFKC で畳む（／ → /）
  assert.equal(u.merchant, "サンプルストア/NFC");
  // 利用取引が「買物」なら注記しない
  assert.equal(u.memo, null);
  assert.equal(u.needsReview, false);
});

test("三井住友: 項目名が無いHTML由来の本文も読める（保険）", () => {
  const r = smbcEmailParser.parse(fixture("smbc-usage-html.txt"));

  assert.equal(r.kind, "usage");
  assert.equal(r.cardLabel, "三井住友カードデビュープラスVISA");

  const u = r.usages[0];
  assert.equal(u.date, "2026-09-23");
  assert.equal(u.time, "16:54");
  assert.equal(u.amount, 4950);
  // 行末の利用区分（買物）は切り離す
  assert.equal(u.merchant, "ユニクロ・GU・PLSTオンライン");
});

test("三井住友: 海外加盟店の `880.00JPY` 表記の金額を読む（実物の形）", () => {
  const body = fixture("smbc-usage.txt")
    .replace("◇利用先：サンプルストア／ＮＦＣ", "◇利用先：WL *STEAM PURCHASE")
    .replace("◇利用金額：2,200円", "◇利用金額：880.00JPY");
  const r = smbcEmailParser.parse(body);

  assert.equal(r.kind, "usage");
  assert.equal(r.usages[0].amount, 880);
  assert.equal(r.usages[0].merchant, "WL *STEAM PURCHASE");
});

test("三井住友: キャッシングは自動確定させない", () => {
  const body = fixture("smbc-usage.txt").replace("◇利用取引：買物", "◇利用取引：キャッシング");
  const u = smbcEmailParser.parse(body).usages[0];

  assert.equal(u.needsReview, true);
  assert.equal(u.memo, "利用区分: キャッシング");
});

test("三井住友: 本文のカード名がシード済みのパターンに当たる", () => {
  const r = smbcEmailParser.parse(fixture("smbc-usage.txt"));
  // supabase/migrations/20260923000001_email_cards.sql で登録したパターン
  assert.ok(normalizeMerchant(r.cardLabel).includes("デビユープラス"));
  // Amazonカードのパターン（未登録）には当たらない
  assert.ok(!normalizeMerchant(r.cardLabel).includes("AMAZON"));
});

test("三井住友: 利用通知でないメールは取り込まない", () => {
  const promo = [
    "いつも三井住友カードをご利用いただきありがとうございます。",
    "Vpassアプリのリニューアルのお知らせです。",
    "キャンペーン期間中は最大10,000円相当のVポイントが当たります。",
  ].join("\n");

  const r = smbcEmailParser.parse(promo);
  assert.equal(r.kind, "other");
  assert.equal(r.usages.length, 0);
});

test("三井住友: 利用日はあるのに金額が無ければ、該当箇所を添えて失敗させる", () => {
  const broken = `◇利用日：2026/09/23 16:54
内容は Vpass アプリでご確認ください`;
  const r = smbcEmailParser.parse(broken);

  assert.equal(r.kind, "error");
  assert.match(r.error ?? "", /読み取れませんでした/);
  // 本文を見に行かずに直せるよう、読めなかった箇所を含める
  assert.match(r.error ?? "", /Vpass/);
});

// ---------------------------------------------------------------- ポケットカード

test("ポケットカード: 利用1件を読む（店名は出ない仕様）", () => {
  const r = pocketcardEmailParser.parse(fixture("pocketcard-usage.txt"));

  assert.equal(r.kind, "usage");
  assert.equal(r.cardLabel, "ZOZOCARD2");
  assert.equal(r.usages.length, 1);

  const u = r.usages[0];
  assert.equal(u.date, "2026-09-23");
  assert.equal(u.time, "16:51:00");
  assert.equal(u.amount, 3300);
  assert.equal(u.merchant, "ポケットカード加盟店");
  assert.equal(u.needsReview, false);
});

test("ポケットカード: カード名がシード済みのパターンに当たる", () => {
  const r = pocketcardEmailParser.parse(fixture("pocketcard-usage.txt"));
  assert.ok(normalizeMerchant(r.cardLabel).includes("ZOZOCARD"));
});

test("ポケットカード: キャッシングは自動確定させない", () => {
  const body = fixture("pocketcard-usage.txt").replace("ポケットカード加盟店\n\n■ご利用日時", "ネットキャッシング\n\n■ご利用日時");
  const r = pocketcardEmailParser.parse(body);

  assert.equal(r.usages[0].merchant, "ネットキャッシング");
  assert.equal(r.usages[0].needsReview, true);
});

test("ポケットカード: 宣伝メールは取り込まない", () => {
  const r = pocketcardEmailParser.parse("いつもＺＯＺＯＣＡＲＤ２をご利用いただき、誠にありがとうございます。\nセール開催のお知らせです。");
  assert.equal(r.kind, "other");
});

// ---------------------------------------------------------------- 取引への変換

test("ZOZOカードの利用は店名が無くても被服費になる", () => {
  // seed の「ZOZOカードの利用はすべて被服費」に相当するルール
  const rules: Rule[] = [
    {
      id: "zozo-all",
      priority: 40,
      match_type: "contains",
      pattern: "",
      account_id: "acct-zozo",
      set_type: "expense",
      category_id: "cat-clothes",
      to_account_id: null,
      channel: "card",
      memo_template: null,
      is_active: true,
    },
  ];

  const r = pocketcardEmailParser.parse(fixture("pocketcard-usage.txt"));
  const c = classify({ matchText: r.usages[0].matchText, direction: "out" }, "acct-zozo", rules);

  assert.equal(c.category_id, "cat-clothes");
  assert.equal(c.ruleId, "zozo-all");
});

test("同じメールを2回解析しても重複キーは変わらない", () => {
  const body = fixture("smbc-usage.txt");
  assert.equal(
    smbcEmailParser.parse(body).usages[0].dedupSeed,
    smbcEmailParser.parse(body).usages[0].dedupSeed,
  );
});

// ------------------------------------------------- メール速報とCSVの重複排除

const emailTx = (o: Partial<EmailTransaction> & { id: string }): EmailTransaction => ({
  date: "2026-09-23",
  amount: 9980,
  merchant_normalized: "ユニクロ",
  category_id: null,
  status: "pending_review",
  memo: null,
  ...o,
});

test("重複排除: 日付がずれていても金額と店名が合えば同じ取引とみなす", () => {
  // 速報は売上データの到着時に配信されるので、利用日とずれる
  const d = findEmailMatch(
    { date: "2026-09-25", amount: 9980, matchText: "ユニクロ・GU・PLSTオンライン" },
    [emailTx({ id: "a" })],
  );

  assert.equal(d.kind, "merge");
  assert.equal(d.kind === "merge" && d.target.id, "a");
});

test("重複排除: 4日以上離れていたら別の取引", () => {
  const d = findEmailMatch(
    { date: "2026-09-28", amount: 9980, matchText: "ユニクロ" },
    [emailTx({ id: "a" })],
  );
  assert.equal(d.kind, "insert");
});

test("重複排除: 金額が違えば別の取引", () => {
  const d = findEmailMatch(
    { date: "2026-09-23", amount: 9981, matchText: "ユニクロ" },
    [emailTx({ id: "a" })],
  );
  assert.equal(d.kind, "insert");
});

test("重複排除: 金額と日付が同じでも、店名が明らかに違えば別の取引", () => {
  const d = findEmailMatch(
    { date: "2026-09-23", amount: 9980, matchText: "ローソン" },
    [emailTx({ id: "a", merchant_normalized: "セブンイレブン" })],
  );
  assert.equal(d.kind, "insert");
});

test("重複排除: 店名が出ないカードは金額と日付だけで判断する", () => {
  // ポケットカードは「ポケットカード加盟店」しか出さない（13章）
  const d = findEmailMatch(
    { date: "2026-09-23", amount: 6525, matchText: "ZOZOTOWN" },
    [emailTx({ id: "a", amount: 6525, merchant_normalized: "ポケツトカード加盟店" })],
  );
  assert.equal(d.kind, "merge");
});

test("決まり文句: 括弧付きの「Mastercard加盟店（買物）」も店名ではないと分かる", () => {
  // 正規化で括弧が消えて「…加盟店買物」になる。末尾で見ていたので覚えてしまっていた
  assert.equal(isPlaceholderMerchant(normalizeMerchant("Mastercard加盟店（買物）")), true);
  assert.equal(isPlaceholderMerchant(normalizeMerchant("ポケットカード加盟店")), true);
  assert.equal(isPlaceholderMerchant(normalizeMerchant("ネットキャッシング")), true);
  assert.equal(isPlaceholderMerchant(normalizeMerchant("ZOZOTOWN")), false);
});

test("重複排除: 店名で絞れないまま候補が複数なら、取り違えずに人へ渡す", () => {
  const candidates = [
    emailTx({ id: "a", amount: 6525, merchant_normalized: "ポケツトカード加盟店" }),
    emailTx({ id: "b", amount: 6525, merchant_normalized: "VISA加盟店", date: "2026-09-22" }),
  ];
  const d = findEmailMatch({ date: "2026-09-23", amount: 6525, matchText: "" }, candidates);

  assert.equal(d.kind, "ambiguous");
  assert.equal(d.kind === "ambiguous" && d.candidates.length, 2);
});

test("重複排除: 同じ速報を2件のCSV行に当てない", () => {
  const used = new Set(["a"]);
  const d = findEmailMatch(
    { date: "2026-09-23", amount: 9980, matchText: "ユニクロ" },
    [emailTx({ id: "a" })],
    used,
  );
  assert.equal(d.kind, "insert");
});

test("重複排除: 人が決めた費目は上書きしない", () => {
  assert.equal(keepsClassification(emailTx({ id: "a", status: "confirmed", category_id: "c1" })), true);
  // まだ分類されていないものはCSV側の分類でよい
  assert.equal(keepsClassification(emailTx({ id: "a", status: "pending_review", category_id: null })), false);
  assert.equal(keepsClassification(emailTx({ id: "a", status: "confirmed", category_id: null })), false);
});

// ---------------------------------------------------------------- 京都銀行の入金通知

test("京都銀行: 入金通知から日時・金額・内容を入金として読む", () => {
  const r = kyotoEmailParser.parse(fixture("kyoto-deposit-email.txt"));
  assert.equal(r.kind, "usage");
  assert.equal(r.error, null);
  assert.equal(normalizeMerchant(r.cardLabel), "京銀ダイレクトバンキング");
  const u = r.usages[0];
  assert.equal(u.date, "2026-09-25");
  assert.equal(u.time, "01:05:58");
  assert.equal(u.amount, 284988);
  assert.equal(u.direction, "in");
});

test("京都銀行: 内容はCSVの摘要と同じ形に正規化され、給与のルールに当たる", () => {
  const u = kyotoEmailParser.parse(fixture("kyoto-deposit-email.txt")).usages[0];
  // CSV では ﾊﾟﾅｿﾆﾂｸｲﾝﾀﾞｽﾄﾘ-(ｶ。メールは全角で長音が ―。同じ形になればCSV取込で上書きされる
  assert.equal(normalizeMerchant(u.matchText), normalizeMerchant("ﾊﾟﾅｿﾆﾂｸｲﾝﾀﾞｽﾄﾘ-(ｶ"));

  const salary: Rule = {
    id: "r1",
    priority: 10,
    match_type: "prefix",
    pattern: "パナソニツクインダストリー",
    account_id: "kyoto",
    set_type: "income",
    category_id: "salary",
    to_account_id: null,
    channel: "bank",
    memo_template: null,
    is_active: true,
  };
  const cls = classify({ matchText: u.matchText, direction: "in" }, "kyoto", [salary]);
  assert.equal(cls.type, "income");
  assert.equal(cls.category_id, "salary");
});

test("京都銀行: 入金通知でないメールは対象外", () => {
  const r = kyotoEmailParser.parse(
    "いつも京銀ダイレクトバンキングをご利用いただきありがとうございます。\nログインがありました。",
  );
  assert.equal(r.kind, "other");
});

test("京都銀行: 差出人で担当が決まる", () => {
  assert.equal(parserFor("京都銀行 <info@kyotobank.co.jp>")?.id, "kyoto");
});

// ---------------------------------------------------------------- 楽天カード

test("楽天カード: 利用通知から利用日・利用先・金額を読む", () => {
  const r = rakutenEmailParser.parse(fixture("rakuten-usage-email.txt"));
  assert.equal(r.kind, "usage");
  assert.equal(r.usages.length, 1);
  const u = r.usages[0];
  assert.equal(u.date, "2026-09-16");
  assert.equal(u.amount, 100000);
  // 「0円」（調整可能な金額）や「500ポイント」を金額と取り違えない
  assert.ok(normalizeMerchant(u.matchText).startsWith("楽天証券"));
  // 口座の特定に使うカード名。card_patterns の「楽天カード」に当たる
  assert.ok(normalizeMerchant(r.cardLabel).includes("楽天カード"));
});

test("楽天カード: 1通に2件載っていれば2件とも読む", () => {
  const two = fixture("rakuten-usage-email.txt").replace(
    "■支払月: 2026/10",
    "■支払月: 2026/10\n\n■利用日: 2026/09/20\n■利用先: 楽天市場\n■利用金額: 1,234 円",
  );
  const r = rakutenEmailParser.parse(two);
  assert.deepEqual(
    r.usages.map((u) => [u.date, u.amount]),
    [
      ["2026-09-16", 100000],
      ["2026-09-20", 1234],
    ],
  );
});

test("楽天カード: 利用通知でないメールは対象外", () => {
  const r = rakutenEmailParser.parse("楽天カードをご利用いただき誠にありがとうございます。\nお引き落とし日のご案内です。");
  assert.equal(r.kind, "other");
});

test("楽天カード: 差出人で担当が決まる", () => {
  assert.equal(parserFor("楽天カード <info@mail.rakuten-card.co.jp>")?.id, "rakuten");
});

// ---------------------------------------------------------------- PayPayカード

test("PayPayカード: 請求金額のお知らせから支払日と請求額を読む（実物の形）", () => {
  const r = paypaycardEmailParser.parse(fixture("paypaycard-billing-email.txt"));

  assert.equal(r.kind, "statement");
  assert.equal(r.cardLabel, "PayPayカード(Visa)");
  assert.deepEqual(r.statement, { paymentDate: "2026-10-27", amount: 1855 });
  assert.equal(r.usages.length, 0);
  // 口座は card_patterns の PAYPAYカード で決まる（migration 20261017000001）
  assert.ok(normalizeMerchant(r.cardLabel).includes("PAYPAYカード"));
});

test("PayPayカード: 0円の請求と宣伝メールは対象外にする", () => {
  const zero = fixture("paypaycard-billing-email.txt").replace("1,855円", "0円");
  assert.equal(paypaycardEmailParser.parse(zero).kind, "other");
  assert.equal(paypaycardEmailParser.parse("まるごとフラットリボのご案内").kind, "other");
});

test("PayPayカード: 支払い日が読めなければ解析できずにする", () => {
  const broken = fixture("paypaycard-billing-email.txt").replace("2026年10月27日", "10月27日");
  const r = paypaycardEmailParser.parse(broken);
  assert.equal(r.kind, "error");
  assert.match(r.error ?? "", /支払い日/);
});
