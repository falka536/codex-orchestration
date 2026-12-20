# codex-orchestration

Codexへの依頼を、実装 → テスト → レビュー → リーダー判断の流れで進めるツールです。

## 必要環境

- Node.js 18以上（外部npmパッケージ不要）
- 実行時は認証済みCodex CLI。`codex exec --help`が動くこと
- AIが変更してよい、専用の検証用リポジトリ

## 起動

```powershell
npm test
npm run demo
npm start -- --target C:\path\to\test-repository
```

実行時はリーダーへ依頼を入力します。仕様案を確認し、`/run`で作業を開始します。
追加の要望を入力すると仕様案を更新します。`/quit`で中止できます。
最大3サイクルで、解決しない場合は相談として停止します。

`npm run demo`は固定応答による進行確認です。AI呼び出し・コード変更・実テストは行いません。
実運転ではCLIの利用枠を消費し、対象内のコード・テストを編集します。
自動commit、push、依存インストールは工程に含めません。

Codex実行ファイルは`CODEX_BIN`、PATH、Windowsの現在のユーザーにインストールされたCodexアプリの順に探します。
アプリの検出には読み取り専用の`Get-AppxPackage`を使い、PATHやシステム設定は変更しません。
自動検出できない場合、`CODEX_BIN`に実行ファイルの絶対パスを設定できます。
Windowsでは`.exe`を指定してください。シェルスクリプトや`.cmd`のラッパーは対象外です。

```powershell
$env:CODEX_BIN = 'C:\path\to\codex.exe'
npm run smoke:ai
```

`spawn codex ENOENT`は実行ファイルの探索失敗です。AIのツール実行時に出る
`app runtime provisioning service is unavailable`とは別の段階のエラーです。

## 設定・ログ

設定例は[config.example.json](config.example.json)です。`--config <JSONファイル>`で指定できます。
サイクル数は`maxRounds`、制限時間は`timeoutMs`、工程順は`stages`、役割別の設定は`roles`で指定します。
`roles`ではモデル、推論レベル、CLIプロファイル、sandbox、使用する既存スキルを設定できます。
例えば`roles.leader.model`でリーダー、`roles.tester.model`でテスターのモデルIDを指定します。
省略時はCLIの既定設定を使います。役割別スキルには、その担当の責務に合うものを指定してください。
UTの作成・実行はテスターが担当し、リーダーは各担当の報告から判断します。
実AIの検証でも`npm run smoke:ai -- --config <JSONファイル>`で同じ設定を使えます。
役割の指示は`roles/`、実行結果は公開対象外の`runs/`へ保存します。
ログは`runs/<実行ID>/<役割>/<呼び出し番号>/`に分けて保存します。番号は実行全体の呼び出し順です。
各フォルダには`prompt.txt`、`result.json`、`events.jsonl`、`stderr.log`、`schema.json`、`invocation.json`があります。
`invocation.json`ではCLIへ渡したモデル指定と起動引数を確認できます。サーバー側の実モデル名を記録するものではありません。
実行履歴からの自動再開は未対応です。

`.gitignore`は実行ログ、依存、生成物、環境変数・一般的な認証ファイルを除外します。
公開前には`git status --short`と差分で対象を確認してください。認証ファイルをコピーしないでください。

## TODO

- 工程間で重複する確認の整理
- テスト結果とスキル利用の検証強化
- 中断時の復旧と実行再開
