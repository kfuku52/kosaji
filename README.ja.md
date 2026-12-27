![Kosaji（小さじ）— A spoonful of productivity](docs/assets/kosaji-header.png)

# Kosaji（小さじ）

[![Validate](https://github.com/kfuku52/kosaji/actions/workflows/validate.yml/badge.svg?branch=main)](https://github.com/kfuku52/kosaji/actions/workflows/validate.yml)

[English](README.md) · [プライバシー](PRIVACY.md) · [開発手順](CONTRIBUTING.md) · [脆弱性の報告](SECURITY.md)

KosajiのChrome拡張機能はそれぞれ単独で使えます。使いたいものだけを導入できます。

| 製品 | 主な機能 | 導入するフォルダー |
| --- | --- | --- |
| <img src="extensions/gmail/assets/icon-32.png" width="20" alt=""> [Kosaji Mail](extensions/gmail/README.md) | Gmailの宛先確認、コピーのルール、返信表示の調整 | `extensions/gmail` |
| <img src="extensions/github/assets/icon-32.png" width="20" alt=""> [Kosaji Repo](extensions/github/README.md) | GitHubの会話の展開、定型返信、添付ファイル名の保持 | `extensions/github` |
| <img src="extensions/calendar/assets/icon-32.png" width="20" alt=""> [Kosaji Calendar](extensions/calendar/README.md) | Google カレンダーの予定確認、重複の把握、会議リンクの起動 | `extensions/calendar/dist/extension` |
| <img src="extensions/docs/packages/extension/assets/icon-32.png" width="20" alt=""> [Kosaji Cite](extensions/docs/README.md) | Google ドキュメントでZoteroの引用と文献一覧を管理 | `extensions/docs/dist/extension` |

## 導入と更新

1. ソースを継続して使う場所に保存します。CalendarとCiteは[自分のGoogleプロジェクトを設定してビルド](docs/google-setup.md)します。Citeには専用のHTTPSページとmacOS用の補助アプリも必要です。
2. Chromeの `chrome://extensions` で「デベロッパー モード」を有効にし、「パッケージ化されていない拡張機能を読み込む」から上記のフォルダーを選びます。初回は検証用のプロファイルを推奨します。
3. 設定画面で必要な機能を選びます。外部CLI、AIサービス、Google APIへのデータ送信が発生する機能は、先に各製品のプライバシー説明を確認してください。

更新時は同じフォルダー内のファイルを差し替え、拡張機能と対象タブを再読み込みします。補助アプリは別途更新してください。拡張機能を削除したりIDが変わったりすると以前の設定を使えなくなる場合があります。同じアカウントや文書で複数のコピーを同時に動かさないでください。

不具合や要望はGitHub Issues、変更提案はPull Requestで受け付けます。対応は可能な範囲で行います。個人情報や実データは書き込まないでください。脆弱性は[非公開の報告手順](SECURITY.md)を参照してください。

コードとオリジナルのアイコンは[MITライセンス](LICENSE)で提供します。本プロジェクトは各サービスの運営元から独立しています。
