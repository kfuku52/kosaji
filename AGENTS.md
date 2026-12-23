# Working on Kosaji

- Work from the root and use the version in .node-version and the package manager in package.json.
- Run npm run setup and npm run validate for affected products. Shared tooling, CI and cross-product changes require all products. Check changes to workflows with actionlint.
- Keep standalone runtime files self-contained. Keep shared test tooling in packages/shared. The root check compares duplicated runtime modules.
- Use synthetic data and temporary browser profiles. Never install native hosts on a user profile, submit external content, open real meetings or edit real documents as part of routine tests.
- Keep local identifiers, credentials, diagnostics and private paths out of code and packages. Document new permissions and third-party data transfers.
- Do not publish, tag, change repository visibility, or deploy cloud resources without a specific request.
