# Packaging

Each extension has its own version in its manifest, package metadata and lockfile. Cite also has a product version in `packages/core/src/version.js` relative to its directory. The first product versions are 0.1.0. Review bridge compatibility before changing Cite’s minor version.

| Product directory | Tag pattern | Contents of a product bundle |
| --- | --- | --- |
| gmail | `kosaji-mail-vX.Y.Z` | Source, unpacked extension, optional Mac helper |
| github | `kosaji-repo-vX.Y.Z` | Source with optional native helper, unpacked extension |
| calendar | `kosaji-calendar-vX.Y.Z` | Source for a build with your OAuth configuration |
| docs | `kosaji-cite-vX.Y.Z` | Source and manual macOS companion, requiring your own Node.js installation |

## Inspect a local build

From a clean, full Git checkout with complete tags, run `npm run setup`, `npm run validate` and `npm run bundle -- gmail` (or another product directory). The bundle command creates a new directory under `dist/`. It refuses to replace an existing bundle. From that directory run `shasum -a 256 -c SHA256SUMS`. Verify the source revision independently. Checksums distributed with a file detect corruption but do not authenticate the publisher.

A source ZIP contains one extension and common development tools. Use `npm run setup -- PRODUCT` and `npm run validate -- PRODUCT` with the included directory name. For Calendar and Cite, follow the [Google setup guide](google-setup.md) before loading the result. Placeholder builds are for tests only. Never distribute credentials, local browser state or a preconfigured Picker endpoint.

The draft workflow is manual and restricted to a product tag with a matching version on a reviewed main-branch commit in the public repository. It verifies the ZIPs and uploads them to a draft for review. It does not create tags or publish the draft. Check privacy, licensing, permissions and compatibility before any separate publication decision.
