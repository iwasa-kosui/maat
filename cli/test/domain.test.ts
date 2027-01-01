import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sourceFile } from "../src/adapter/digest.ts";
import { renderDiff } from "../src/adapter/git-diff.ts";
import { AccessToken, LoginUrl } from "../src/domain/auth.ts";
import { Comparison, VersionCheck } from "../src/domain/comparison.ts";
import { Manifest, ServerVersion, DirectoryRecord } from "../src/domain/manifest.ts";
import { ProjectId } from "../src/domain/project-id.ts";
import { PullPlan } from "../src/domain/pull.ts";
import { PushPlan, Settlement } from "../src/domain/push.ts";
import { HttpStatus, Verdict } from "../src/domain/response.ts";
import { NamedText, SourceSet, SourceText, type SourceName } from "../src/domain/sources.ts";
import { Target } from "../src/domain/target.ts";

function must<T>(result: Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>): T {
  assert.ok(result.ok);
  return result.value;
}

const target = must(Target.parse("https://maat.invalid"));
const project = must(ProjectId.parse("demo"));
const version = (value: string | null) => must(ServerVersion.fromHeader(value));
const set = (files: Partial<Record<SourceName, string>>) =>
  SourceSet.of(
    Object.entries(files).map(([name, text]) => sourceFile(name === "plan.maat" ? name : "decisions.maat", must(SourceText.parse(text)))),
  );

const recorded = set({ "decisions.maat": "d", "plan.maat": "p" });
const manifest = Manifest.of(target, project, version("3"), recorded);

const plan = (local: SourceSet, server: SourceSet, current: string | null, consent: "preview" | "confirmed") =>
  PushPlan.decide({
    local,
    comparison: Comparison.of(manifest, local, server),
    version: VersionCheck.of(manifest.version, version(current)),
    consent,
  });

describe("接続先", () => {
  it("origin だけを受け付ける", () => {
    assert.equal(must(Target.parse("https://maat.invalid/")).origin, "https://maat.invalid");
    assert.equal(must(Target.parse("http://localhost:8787")).kind, "local");
    for (const url of ["http://192.168.0.1", "http://localhost.invalid", "ftp://x", "https://a@b.invalid", "https://b.invalid?x=1"]) {
      assert.ok(!Target.parse(url).ok, url);
    }
  });

  it("--url と記録と環境変数の順に使う", () => {
    const other = must(Target.parse("http://localhost:1"));
    assert.equal(must(Target.resolve({ recorded: target, environment: other.origin })).origin, target.origin);
    assert.equal(must(Target.resolve({ flag: other.origin, environment: target.origin })).origin, other.origin);
    assert.ok(!Target.resolve({ flag: other.origin, recorded: target }).ok);
    assert.ok(!Target.resolve({ environment: "" }).ok);
  });
});

describe("pull の判断", () => {
  const decide = (local: SourceSet, server: SourceSet, mode: "protect" | "force") =>
    PullPlan.decide({
      record: DirectoryRecord.recorded(manifest),
      target,
      project,
      local,
      server,
      version: version("4"),
      mode,
    });

  it("記録どおりのファイルは更新する", () => {
    assert.equal(decide(recorded, set({ "decisions.maat": "new" }), "protect").kind, "blocked");
    assert.equal(decide(recorded, set({ "decisions.maat": "new", "plan.maat": "p" }), "protect").kind, "apply");
  });

  it("手元の変更があれば中止し、force は適用する", () => {
    const local = set({ "decisions.maat": "mine" });
    assert.equal(decide(local, recorded, "protect").kind, "blocked");
    assert.equal(decide(local, recorded, "force").kind, "apply");
  });
});

describe("push の判断", () => {
  const edited = set({ "decisions.maat": "mine", "plan.maat": "p" });

  it("版と確認の指定で決まる", () => {
    assert.equal(plan(edited, recorded, "3", "preview").kind, "preview");
    assert.equal(plan(edited, recorded, "3", "confirmed").kind, "send");
    assert.equal(plan(edited, recorded, "4", "confirmed").kind, "stale");
    assert.equal(plan(edited, recorded, "2", "confirmed").kind, "stale");
    assert.equal(plan(edited, recorded, null, "confirmed").kind, "unverifiable");
    assert.equal(plan(recorded, recorded, "3", "confirmed").kind, "unchanged");
    assert.equal(plan(set({ "decisions.maat": "d" }), recorded, "3", "confirmed").kind, "deleted");
  });

  it("版がない側を区別し、サーバー側を優先する", () => {
    const check = (record: string | null, server: string | null) => VersionCheck.of(version(record), version(server)).kind;
    assert.equal(check(null, "3"), "unrecorded");
    assert.equal(check("3", null), "unverifiable");
    assert.equal(check(null, null), "unverifiable");
  });

  it("差分のあるファイルだけを送る", () => {
    const decided = plan(edited, recorded, "3", "confirmed");
    assert.ok(decided.kind === "send");
    assert.deepEqual(decided.files.map((file) => file.name), ["decisions.maat"]);
  });

  it("送信中に変更があれば記録を保つ", () => {
    const current = set({ "decisions.maat": "later", "plan.maat": "p" });
    const settled = Settlement.after({ manifest, sent: edited, current, server: edited, version: version("4") });
    assert.equal(settled.kind, "keep");
  });
});

describe("境界の検証", () => {
  it("未知のファイル名と不正な版を拒否する", () => {
    assert.ok(!NamedText.parseAll({ "../a": "x" }).ok);
    assert.ok(!NamedText.parseAll({ "plan.maat": 1 }).ok);
    assert.ok(!ServerVersion.fromHeader("-1").ok);
    assert.ok(!ServerVersion.fromHeader("1.5").ok);
    assert.equal(version(null).kind, "unversioned");
  });

  it("記録を往復できる", () => {
    assert.deepEqual(must(Manifest.parse(JSON.parse(JSON.stringify(Manifest.toRecord(manifest))))), manifest);
  });

  it("空の出力と URL 以外の行を受け付けない", () => {
    assert.ok(!AccessToken.parse("  \n").ok);
    assert.ok(!AccessToken.parse("Unable to find token").ok);
    assert.ok(!LoginUrl.parse("token eyJa.eyJb.c").ok);
    assert.ok(!LoginUrl.parse("https://x.invalid/?t=eyJa.eyJb.c").ok);
    assert.ok(LoginUrl.parse("https://x.invalid/cdn-cgi/access/cli").ok);
  });

  it("302 は Access のログインだけをログインが必要とする", () => {
    const judged = (status: number, location: string) =>
      Verdict.of({
        target,
        expected: HttpStatus.of(200),
        status: HttpStatus.of(status),
        location,
        contentType: null,
        body: "",
      }).kind;
    assert.equal(judged(302, "/cdn-cgi/access/login/x"), "login-required");
    assert.equal(judged(302, "/elsewhere?next=/cdn-cgi/access/login"), "redirected");
    assert.equal(judged(307, "/cdn-cgi/access/login"), "redirected");
  });

  it("状態はコンパニオンオブジェクト以外では組み立てられない", () => {
    // @ts-expect-error
    const forged: PushPlan = { kind: "unchanged" };
    assert.equal(forged.kind, "unchanged");
  });
});

describe("色付きの差分", () => {
  it("git の色を残し、書式文字を符号位置で表示する", async () => {
    const result = await renderDiff(
      [{ name: "plan.maat", before: must(SourceText.parse("a\n")), after: must(SourceText.parse("b\u202e\n")) }],
      "always",
    );
    const patch = must(result);
    assert.ok(patch.includes("\u001b["));
    assert.ok(patch.includes("<U+202E>"));
    assert.ok(!patch.includes("\u202e"));
  });
});
