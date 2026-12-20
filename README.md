# codex-orchestration

Codexに依頼を渡し、仕様整理・実装・テスト・レビューを順番に進めるCLIツールです。
担当が詰まった場合はリーダーへ戻り、ターミナルで対応を相談できます。
リーダーは同じ作業中の会話を継続します。ユーザー担当の手動確認が残る場合は、自動工程を終えたうえで未実施項目を報告します。

## 必要環境

- Node.js 18以上
- 認証済みのCodex CLI（`codex exec --help`が動くこと）
- AIが変更してよい対象リポジトリ

このツール自体に追加のnpmパッケージは必要ありません。対象プロジェクトの依存は事前に導入してください。

## はじめる

```bash
cp settings.example.json settings.json
cp config.example.json config.json
```

`settings.json`の`target`を対象repoのパスに変更します。
モデルやサイクル数を変更する場合は`config.json`を編集してください。

```bash
npm start -- --name "movement"
```

1. リーダーに依頼を入力する。
2. `tasks/movement/specification.md`を確認・編集して保存する。
3. ターミナルで`/run`を入力する。

終了結果と担当ログは`tasks/movement/logs/`に保存されます。
作業名の省略や同名での再実行にも対応しています。

簡易仕様書を用意している場合は、最初の入力として渡せます。

```bash
npm start -- --name "movement" --spec ./brief.md
```

リーダーがファイルの内容から仕様案を整理します。元ファイルは変更せず、作業用の仕様案を確認して`/run`で開始します。

## 操作

| コマンド | 操作 |
|---|---|
| `/spec` | 仕様案を表示 |
| `/run` | 保存済み仕様を確定して実装から実行 |
| `/retry` | 相談中に同じ担当を再試行 |
| `/quit` | 中止して終了 |

## ドキュメント

- [使い方](docs/usage.md)：対話、相談、実行結果、確認コマンド
- [設定・カスタマイズ](docs/configuration.md)：パス、モデル、AI追加、既存スキル
- [仕様・内部構成](docs/architecture.md)：役割、処理の流れ、完了条件、ログ構造
- [トラブルシューティング](docs/troubleshooting.md)：CLIの検出、Node.js、実行環境
- [サブエージェント版スキル](docs/subagent-skill.md)：既存CLIとは別の最小ワークフロー

## TODO

- テスト結果とスキル利用の検証強化
- 中断後の復旧
- 完了後の追加依頼
