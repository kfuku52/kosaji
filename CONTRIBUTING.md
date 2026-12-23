# Development

The four products have separate dependency locks, version numbers and manifests. Use the full repository for development. Install Node.js 22.13.0, npm 11.9.0, Git, zip and unzip on macOS or Linux. From the repository root run

```sh
npm run setup
npm run validate
```

Setup installs locked development dependencies and downloads a pinned Chrome for Testing for Mail and Repo. Use `npm run setup -- gmail` and `npm run validate -- gmail` to select a product. Other directories are `github`, `calendar` and `docs`. Run `npm run validate:quick` for a short feedback cycle. Full validation uses fixtures and temporary profiles. It never requires live credentials. Node and npm versions on your PATH must match the tools above.

Use a focused branch. Explain the problem, proposed change, tests and any permission or storage changes. Add a regression test for a bug fix. Keep browser permissions narrow and preserve local data. For interoperability code, record public specifications and independently generated fixtures in [provenance](extensions/docs/docs/PROVENANCE.md). Never include third-party implementation code or real account data in fixtures.

Keep secrets, build output and private configuration outside the repository. Before proposing changes to a native helper or Google integration, describe how to disable it and which data leaves the machine. See [privacy](PRIVACY.md), [security](SECURITY.md) and [packaging](docs/packaging.md).
