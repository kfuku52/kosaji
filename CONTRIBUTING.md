# Development

The four products have separate dependency locks, version numbers and manifests. Use the full repository for development. Install Node.js 22.13.0, npm 11.9.0, Git, zip and unzip on macOS or Linux. From the repository root run

```sh
npm run setup
npm run validate
```

Setup installs locked development dependencies and downloads a pinned Chrome for Testing for Mail and Repo. Use `npm run setup -- gmail` and `npm run validate -- gmail` to select a product. Other directories are `github`, `calendar` and `docs`. Run `npm run validate:quick` for a short feedback cycle. Full validation uses fixtures and temporary profiles. It never requires live credentials. Node and npm versions on your PATH must match the tools above.

Use a focused branch. Explain the problem, proposed change, tests and any permission or storage changes. Add a regression test for a bug fix. Keep browser permissions narrow and preserve local data. For interoperability code, record public specifications and independently generated fixtures in [provenance](extensions/docs/docs/PROVENANCE.md). Never include third-party implementation code or real account data in fixtures.

Keep secrets, build output and private configuration outside the repository. Before proposing changes to a native helper or Google integration, describe how to disable it and which data leaves the machine. See [privacy](PRIVACY.md), [security](SECURITY.md) and [packaging](docs/packaging.md).

## Measure performance

Run these offline benchmarks from a full checkout after setup. Replace `HEAD` with a trusted baseline commit when comparing committed changes. These scripts execute code from that revision and compare its output with the working tree. The browser benchmarks use temporary profiles.

```sh
node extensions/gmail/scripts/benchmark-guard-controller.cjs HEAD
node extensions/gmail/scripts/benchmark-recipients.cjs HEAD
node extensions/github/scripts/benchmark-timeline-count.cjs HEAD
node extensions/github/scripts/benchmark-quick-replies.cjs HEAD
node extensions/calendar/scripts/benchmark-schedule.cjs HEAD
node extensions/calendar/scripts/benchmark-popup.cjs HEAD
node extensions/calendar/scripts/benchmark-popup-labels.cjs HEAD
node extensions/docs/scripts/benchmark-field-text.js HEAD
node extensions/docs/scripts/benchmark-google-docs-refresh.js 73 0
```

The last command runs only the current checkout with 73 synthetic citations and zero simulated network delay. Run it on both revisions and compare the final state hashes, request counts and median durations. For all four products, repeat measurements on the same machine with other workloads idle.
