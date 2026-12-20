# 設定・カスタマイズ

[README](../README.md) · [使い方](usage.md) · [仕様](architecture.md)

## 起動設定：settings.json

[settings.example.json](../settings.example.json)をrepo直下へコピーして編集します。

```json
{
  "target": "../your-project",
  "config": "config.json"
}
```

| 項目 | 内容 |
|---|---|
| `target` | AIに作業させるrepoのパス |
| `config` | 役割・モデル等の設定ファイルのパス |

settings内の相対パスはこのツールのrepoルート基準です。
`--target`・`--config`はsettingsより優先し、起動時のカレントディレクトリ基準で解決します。
`--settings`で別ファイルを選べます。`config`指定がなければ、直下の`config.json`が存在する場合に読みます。
設定ファイルに不明な項目や不正な値がある場合は起動を中止します。

## 実行設定：config.json

[config.example.json](../config.example.json)が設定例です。省略した項目には既定値を使います。

| 項目 | 既定値 | 内容 |
|---|---|---|
| `maxRounds` | `3` | 自動修正サイクルの上限。1以上の整数 |
| `timeoutMs` | `600000` | 1回のAI呼び出しの制限時間。1000以上の整数 |
| `stages` | worker → tester → reviewer → leader | 工程順 |
| `roles` | `{}` | 役割別の設定 |

`maxRounds`は自動修正の上限です。相談後にユーザーが明示する再試行・再実行は追加作業として扱います。
`timeoutMs`は仕様相談・実装・テスト等の呼び出しごとに適用し、全工程合計の時間ではありません。

## モデルと役割別の設定

```json
{
  "roles": {
    "leader": {
      "model": "gpt-6.1-sol",
      "reasoningEffort": "low"
    },
    "worker": {
      "model": "gpt-6.1-terra",
      "reasoningEffort": "medium"
    }
  }
}
```

モデルIDは利用するCLI・アカウントで使用できるものを指定してください。
未指定のモデル・推論レベル・プロファイルはCLIの通常設定を使います。

| 役割別項目 | 指定内容 |
|---|---|
| `model` | モデルID。CLIの`--model`へ渡す |
| `reasoningEffort` | `minimal` / `low` / `medium` / `high` / `xhigh`。モデル側の対応も必要 |
| `profile` | 既存CLIプロファイル名。`--profile`へ渡す |
| `sandbox` | `read-only`または`workspace-write` |
| `skills` | 使用する既存スキル名の配列 |

leaderとreviewerはread-only固定です。workerとtesterはworkspace-write、追加した役割はread-onlyが初期値です。
モデルの料金・速度・利用可能性はCLI側の条件に従います。このツールが認証やグローバル設定を書き換えることはありません。

## AIの役割を追加する

1. `roles/verifier.md`等を作り、責務・編集範囲・判定基準・報告形式を書く。
2. `stages`へ追加する。例：`["worker", "tester", "verifier", "reviewer", "leader"]`。
3. 必要に応じて`roles.verifier`へモデルやスキルを指定する。

役割名は小文字英字から始まる英小文字・数字・`_`・`-`のみで、重複できません。
必須4役は残し、worker → tester → reviewerの順と、leaderが最後であることを維持します。
追加役割も[共通の応答形式](architecture.md#応答と完了条件)に従い、`decision=none`、`specification=""`を返します。
追加工程も成功しない限り、全体を完了扱いにしません。

## 既存スキルとAGENTS.md

例えば`roles.tester.skills`に`["project-test"]`を指定すると、その担当へ`$project-test`の使用とSKILL.mdの確認を指示します。
対象repoの標準的な置き方は`.agents/skills/project-test/SKILL.md`です。
スキルは起動するCLIから利用可能である必要があり、アプリ上のツールやプラグインがそのまま引き継がれるわけではありません。
スキル一覧との機械的な存在照合や、実行証跡の厳密な検証は未対応です。

各呼び出しの作業場所はtargetです。グローバル・対象repoの指示探索はCodex標準の仕組みを使い、適用されるAGENTS.mdと参照先を確認するよう指示します。
別repoにあるこのツールのAGENTS.mdや、任意名のpersonaファイルを自動コピーする処理はありません。
Codex標準のカスタムサブエージェント定義と、このツールの`roles/*.md`も別の仕組みです。

レビュー役にはレビュー用、テスト役にはテスト用というように、担当の責務に合ったスキルを指定してください。
