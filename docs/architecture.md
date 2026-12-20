# 仕様・内部構成

[README](../README.md) · [使い方](usage.md) · [設定](configuration.md)

## 役割と責務

| 役割 | 責務 | ファイル編集 |
|---|---|---|
| leader | 仕様相談、報告の評価、ユーザーへの相談、最終報告 | なし |
| worker | 確定仕様に基づく実装・修正 | 実装コード |
| tester | 仕様に基づくUT作成・実行、実行証拠の報告 | テスト・fixture |
| reviewer | 仕様・コード・テスト内容と実行報告の確認 | なし |
| 進行管理プログラム | 起動、順序、状態保存、完了条件、対話の受け渡し | 作業記録 |

workerはテストスイートの作成・実行をtesterへ渡します。実装に必要な型チェック等は実施できます。
reviewerとleaderは確認のためにUTを繰り返さず、証拠不足を担当へ差し戻します。
テストの正解は元の仕様・受け入れ条件とし、実装の挙動に合わせて期待値を緩めません。

## 処理の流れ

```mermaid
flowchart TD
    A[ユーザーと仕様を相談] --> B[仕様MDを確認・編集]
    B -->|/run| W[実装]
    W --> T[テスト]
    T --> R[レビュー]
    R --> L[リーダー判断]
    L -->|完了条件を満たす| F[完了報告]
    L -->|要修正| W
    W -->|続行不能| C[リーダーからユーザーへ相談]
    T -->|続行不能| C
    R -->|続行不能| C
    L -->|要相談・上限到達| C
    C -->|回答と/retry| D[詰まった担当を再試行]
    C -->|仕様を確定して/run| W
    C -->|/quit| E[中止]
```

各工程は同じ対象repoで逐次実行します。自動のworktree作成や変更のマージは行いません。
仕様が変更された場合は以前の工程結果を無効化し、実装から全工程を再実行します。
実行担当の呼び出しエラーも続行不能の報告に変換し、リーダーへ渡します。
リーダー自体を呼べない場合も、対話中はその事実を表示してユーザーの判断を待ちます。

## Codexとの接続

`codex exec --ephemeral`を呼び出し、役割の指示と入力JSONファイルの参照先をstdinで渡します。
サブエージェントは使わず、各呼び出しは独立したCLIセッションです。
同じ役割が常駐する方式ではなく、会話・仕様・前工程の報告・ユーザーの回答をプログラムが渡し直します。
stdinには役割の指示と`input.json`のパスを渡します。入力中の担当報告は、同じrunnerが受け取った結果については要約と`result.json`・`report.md`のパスへ置き換えます。確定仕様も呼び出し単位の`specification.md`へ保存し、パスで渡します。
修正・再試行では、同じ役割・同じphaseの直前の正常応答を`previousAttempt`として参照できます。前回の仕様の版を記録し、旧版の証拠を現行版の完了証拠として使わないよう指示します。会話履歴や実行プロセスの継続は行いません。
シェルを介したコマンド文字列ではなく、実行ファイルと引数配列で起動します。

JSON Schemaで最終応答を指定し、受信後も必須項目・型・列挙値を検証します。
JSONLイベントとstderrを受信中に保存し、ターミナルの進捗と最終受信状況へ反映します。

## 応答と完了条件

各AIの共通応答は次の項目です。

| 項目 | 内容 |
|---|---|
| `status` | `completed` / `needs_changes` / `blocked` |
| `summary` | 結論と要約 |
| `artifacts` | 成果物の一覧 |
| `checks` | 確認した内容と結果 |
| `issues` | 指摘、不足、続行できない理由 |
| `decision` | リーダーの判断。担当者は`none` |
| `specification` | 仕様整理・相談時の仕様案。実行結果では空文字列 |

リーダーは仕様整理で`ready`・`clarify`、実行判断で`complete`・`revise`・`consult`を返します。
相談時は理由と選択肢を説明し、ユーザーの回答から対応案を整理します。

全体の完了には、次の全条件を要求します。

- リーダーの判断が`complete`。
- 追加した役割も含め、全工程のstatusが`completed`。
- testerのchecksが1件以上ある。
- reviewerのissuesが空である。

checksはAIの報告です。プログラムが独立してテスト終了コードを検証する仕組みではありません。
同様に、スキルの存在・実行やテスターの編集範囲は指示に基づき、ファイル単位の権限制御ではありません。

途中指示・仕様MDの編集は工程終了時に検出し、完了判定前に相談へ戻します。旧結果は履歴の`stale=true`と理由を記録して現行の結果集合から外し、`status.md`・`final-report.md`でも無効と表示します。`/run`による再開で仕様の版を上げ、全工程を実行し直します。自動修正サイクルや相談中の仕様再確定でも、置き換えられる結果を無効と記録します。

## 作業ファイル

```text
tasks/<作業名>/
  README.md                    # 状況・結果への入口
  specification.md             # ユーザーが編集する仕様案
  logs/
    config.json                # 実行時の設定
    session.json               # 対象repo等の情報（通常起動）
    state.json                 # 現在の状態と担当履歴
    status.md                  # 読みやすい状況・結論
    timeline.jsonl             # 工程・相談・ユーザー判断の履歴
    final-report.md            # 最終結果
    specification.md           # 仕様の控え
    specification.approved.md  # 最新の確定仕様
    specifications/            # リーダーの提案履歴
    approved/                  # 確定した仕様の履歴
    <役割>/<呼び出し番号>/
      prompt.txt
      input.json               # 仕様・報告の参照と前回担当の引き継ぎ
      specification.md         # この呼び出しで使う確定仕様（ある場合）
      schema.json
      result.json
      report.md                # 担当結果を読みやすく整形
      events.jsonl
      stderr.log
      invocation.json
      activity.json
```

番号は作業全体の呼び出し順です。`invocation.json`はCLIへ渡したモデル・推論設定・引数を記録し、サーバー側の実モデル名を証明するものではありません。
`activity.json`には最後に受信した状況を保存します。`tasks/`はGitの除外対象です。
接続確認・スモークでは用途に応じた記録を作り、スモークは`fixture/`と起動環境の`runtime.json`も保存します。

## 内部モジュール

| ファイル | 担当 |
|---|---|
| `src/cli.mjs` | ターミナル対話、仕様確定、相談への回答 |
| `src/input-queue.mjs` | 対話入力と実行中の追加指示を保持 |
| `src/startup.mjs`・`src/config.mjs` | 起動設定の解決と設定検証 |
| `src/task.mjs`・`src/specification.mjs` | 作業フォルダ、仕様案、確定履歴 |
| `src/orchestrator.mjs` | 工程、差し戻し、相談、完了条件 |
| `src/codex-runner.mjs`・`src/executable.mjs` | CLI検出・起動とログ受信 |
| `src/contracts.mjs` | AI応答の形式・検証 |
| `src/reporting.mjs`・`src/terminal-ui.mjs` | 状況・結果のMDとターミナル表示 |

## 現在の制限

1件ずつの処理で、正常完了後は終了します。並列実行、完了後の追加依頼、終了後の復旧、同じ対象への多重実行防止は未対応です。
タイムアウト時はCLI本体に終了を要求しますが、子孫プロセス全ての終了は保証しません。
同じ作業ツリーを複数の実行や手作業で同時に変更しない運用を前提とします。
