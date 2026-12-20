# Developer Storage Manager

A local macOS command-line tool for inspecting developer storage, reviewing maintenance options and measuring the space available after a cleanup. The executable is `developer-storage-manager`, with `dsm` as a shorter name.

**Start with `dsm stats` and `dsm scan`.** Running `dsm clean` previews eligible safe items. Removal is permanent and requires an explicit selection and `--apply`. There is no rollback, automatic cleanup, telemetry or cloud service.

## Install or update from npm

On macOS with Node.js 24 or newer, install the latest release and check the version.

```sh
npm install --global developer-storage-manager@latest
dsm --version
```

To run a read-only scan without a global installation, use `npx developer-storage-manager@latest scan`.

## Install from source

Use macOS and Node.js 24 or newer with npm. From the repository root, run

```sh
npm ci
npm run build
npm link
developer-storage-manager --version
dsm --help
```

Use a user-writable npm prefix. You can also run `node dist/cli.js stats` without linking, or `npm run dev -- scan --provider dart` during development. Rebuild after changing source in a linked checkout. To remove the link, run `npm unlink --global developer-storage-manager`. No optional IDE, SDK, package manager or Docker installation is required. Live operations require macOS. Help, provider descriptions and fixture tests work on Linux.

## Inspect

```sh
dsm stats
dsm stats --verbose --binary
dsm stats --volume /System/Volumes/Data --json
dsm providers
dsm scan --summary
dsm scan
dsm scan --verbose
dsm scan --include-trash
dsm scan --category development --risk review
dsm scan --provider vscode --provider dart
dsm scan --volume "/Volumes/External SSD" --include-projects
dsm scan --provider projects --include-projects --json
dsm history --json
```

- Quick stats queries mounted disks and APFS metadata. Verbose stats also walks the home directory, Library, Caches, Application Support, Containers, Group Containers, Logs, Applications and Homebrew. It reports links, large files and coverage gaps. Expect a longer run on large trees. Detailed directory rows overlap and should not be summed.
- Scan uses provider-specific locations. By default it inspects internal volumes only. Select an external disk by volume UUID, device identifier or exact mount point. Disk metadata may show other volumes for context. Project discovery requires configured roots and `--include-projects`. Categories are `development`, `applications`, `projects` and `system`.
- Symlinks have zero attributed target bytes. For an explicitly selected destination volume the Android provider can inspect a directly linked SDK or AVD as a separate inventory root. It leaves the link intact. Missing or disconnected drives give no cleanup authority.
- `scan` leaves Trash out by default. Use `dsm scan --include-trash` to include `~/.Trash` in the `misc` provider. `stats --verbose` also inventories Trash during its home directory walk. If macOS denies access, DSM reports partial coverage (exit 3) and an unknown size. It never changes permissions or empties Trash.
- Use `--binary` for MiB/GiB instead of decimal MB/GB. Use `--no-color` or set `NO_COLOR` for plain terminal output. Partial scans may mean that macOS denied access. Check the listed paths and privacy settings yourself if more coverage is needed.

### Reading the terminal report

`dsm scan --summary` shows storage and per-provider totals for volumes with findings. Read the SAFE and REVIEW columns separately. A dash means no ready action in that group. `Unknown` means a ready action has no reliable estimate. A total with `+ ?` includes a known amount plus actions with unknown savings.

The default `dsm scan` also lists up to five ready SAFE and five ready REVIEW items in descending order of estimated savings, followed by blocked actions grouped by reason and provider. Protected items appear as counts unless they are the only findings, in which case the three largest are shown. Use `dsm scan --verbose` for every finding, full paths, consequences, prerequisites and provider notes. Verbose reports and cleanup previews show shared prerequisites once per group, keeping item-specific requirements next to the affected paths. The display limits never affect selection, cleanup previews, confirmation or JSON results. In particular, `clean --safe` selects **all** eligible safe items in scope.

Colors reinforce the labels. Green marks SAFE, yellow marks REVIEW, red highlights blocked actions and failures, and gray marks protected items. Terminal colors are automatic. To override `NO_COLOR` or use a color-aware pager, run `dsm scan --verbose --color | less -R`. Both `--no-color` and `--json` disable report styling. The storage table uses short container IDs and device names. Use `dsm stats --json` for full UUIDs.

### Interpreting sizes

[APFS volumes share container space](https://support.apple.com/guide/disk-utility/add-delete-or-erase-apfs-volumes-dskua9e6a110/mac). Each container is reported once. Allocated container bytes are capacity minus unallocated space. Per-volume APFS usage and the bytes available through `df -kP` answer different questions. Never sum repeated available values or add snapshot sizes. Without full APFS information, device-level fallback rows may describe shared storage and affected identities cannot authorize cleanup.

Directory measurements use allocated blocks × 512, with logical sizes reported separately. A traversal counts a hard-linked file once and stops at other devices. Estimates exclude blocked and protected items, avoid nested double counting and separate unknown amounts. Clones, sparse files, snapshots, purgeable data and shared layers can change the actual outcome. After apply the tool reports a before/after reading from one selected volume per container. The signed delta can be negative because of concurrent writes. It cannot establish exactly what one action freed.

## Review and apply

```sh
dsm clean
dsm clean --safe --dry-run
dsm clean --target <candidate-id> --dry-run
dsm clean --safe --dry-run --output-plan ./review.json
dsm clean --plan ./review.json
```

Replace `<candidate-id>` with an ID from a fresh scan. Quote paths containing spaces. Repeat the scan's volume and project options when targeting external or project candidates directly. Multiple `--target` flags are allowed. Choose one selection method. Overlapping or mutually exclusive alternatives such as both npm cache actions are rejected.

| Risk | What it means |
| --- | --- |
| SAFE | Regenerable cache or disposable artifact. Closing applications may be required. Rebuilding or downloading data again may take time. |
| REVIEW | Versions, native maintenance or project data. Each selected item requires approval in a terminal. |
| PROTECTED | Inventory only. There is no override. |

Only **ready** items are actionable. Close the associated IDE, browser, build, daemon or updater before rescanning. The tool never stops applications. Where shutdown is required it checks running processes and open files. The scanner uses app bundles to distinguish shared Chromium and Electron helpers, and checks package manager executable names and process titles. An unidentified Electron or ShipIt helper can still block a cache. Blocked items distinguish running tools, open files and unavailable shutdown checks. Incomplete evidence, uncertain identity, exclusions, open files and unexpected tree contents can block a candidate. Age and size influence recommendations, never prove safety.

The following commands **can permanently change data**.

```sh
dsm clean --interactive --apply
dsm clean --target <candidate-id> --apply
dsm clean --plan ./review.json --apply
dsm clean --safe --apply
```

A terminal shows the selection and asks for confirmation even with `--yes`. Without a terminal, and always in JSON mode, apply requires `--yes` and only explicit safe actions. For example, `dsm clean --safe --apply --yes --json` authorizes all ready safe actions in scope. There is no interactive JSON mode. `--dry-run` conflicts with `--apply`.

Saved plans expire after 24 hours. They contain the scope, IDs, risk, volume identity, fingerprints and a consistency hash. No executable commands or target paths are accepted from a plan. The checksum detects edits but is not a signature. Use only plans you trust. Apply rescans, reconstructs the selection, checks device, mount, inode and content metadata, and rechecks eligibility before each action. A stale plan must be regenerated. Output files are created privately and exclusively in an existing directory. Use a new filename each time.

Ctrl+C cancels pending actions. Changes already made are permanent. Review the action results and history if interrupted. Independent actions can continue after an isolated failure. There is no automatic retry.

## Provider support

Run `dsm providers` for the installed catalog. Absent locations and optional tools are normal. A blocked review candidate describes a possible opportunity, with the missing evidence in its reason.

| Provider | Inspection and supported actions |
| --- | --- |
| `vscode` | Stable and Insiders stores, extension manifests, default and profile registrations, platform and semantic versions, application support and logs. [VS Code CLI](https://code.visualstudio.com/docs/configure/command-line) listings can add references when available in read-only mode. Obsolete versions require VS Code's own obsolete marker, a newer registration for that platform and complete known profile coverage. Restart VS Code first. Only named editor caches are safe. Settings, backups, history and extension user data are preserved. Custom extension roots are inventory only. |
| `jetbrains` | Android Studio and JetBrains caches and settings by version. Reads application bundle and product metadata from Applications, user Applications and configured roots. Binary and NUL-padded XML property lists are supported. Malformed bundle metadata blocks stale-version cleanup. Only stale cache/index children with verified newer same-channel installations are reviewable. Full directories, settings, plugins and [Local History](https://www.jetbrains.com/help/idea/directories-used-by-the-ide-to-store-settings-caches-plugins-and-logs.html) are preserved. For current versions use Invalidate Caches with history preserved. |
| `dart` | Measures hidden Analysis Server state. Only `~/.dartServer/.analysis-driver` can be safe. Expect reanalysis after restart. |
| `homebrew` | Cellar and cache separately. [Homebrew dry runs](https://docs.brew.sh/Manpage) gate separate review actions for cleanup and cleanup with all downloads pruned. Old formula versions may be removed. Autoremove is preview only. The tool never deletes Cellar files itself. |
| `gradle` | Uses `GRADLE_USER_HOME` or `~/.gradle`. Reports version and dependency caches, wrappers, native data and daemons. Only recognized old rotated daemon logs at the default location can be safe. Prefer [Gradle retention settings](https://docs.gradle.org/current/userguide/directory_layout.html). |
| `npm`, `nvm` | Discovers npm cache location and separates content, npx and logs. [Offline verification](https://docs.npmjs.com/cli/v11/commands/npm-cache/) can garbage collect. Verification and forced full content-cache cleaning are separate review actions on verified default layouts. Neither runs during scan. Node installations, default/active versions when identifiable and downloads under `NVM_DIR` are inventory only. |
| `docker` | Requires local Docker Desktop, `desktop-linux`, the expected user-owned Unix socket and machine-readable [resource usage](https://docs.docker.com/reference/cli/docker/system/df/). Host image allocation is separate. Review actions cover dangling images or [builder cache](https://docs.docker.com/reference/cli/docker/builder/prune/) older than 168 hours with a verified local builder. No forced or broad prune. Disk images, volumes, containers and installer state are protected. Rebuilds may be expensive and host savings are unknown. |
| `projects` | Detects Node, Dart/Flutter, Gradle, Cargo and Python manifests across configured roots, skipping links, VCS internals, vendors and generated trees. Reports dependency trees, framework caches, evidenced build/dist output, coverage and Python caches. Review is limited to recognized ignored Python cache layouts with tracked manifest and lockfile, Git checks and shutdown evidence. Other outputs stay blocked. Restore manually with the matching package manager, `flutter pub get`, tests or a rebuild. No project scripts run. |
| `pub` | Global tools and dependencies under `PUB_CACHE` or `~/.pub-cache`. Full [Pub cache cleaning](https://dart.dev/tools/pub/cmd/pub-cache) is withheld to protect offline use and global activations. |
| `android` | SDK, NDK, build tools, platforms, system images and virtual devices. Honors Android SDK and AVD environment paths. Use [SDK Manager](https://developer.android.com/tools/sdkmanager) or Device Manager manually. |
| `swiftpm`, `xcode`, `cocoapods` | Isolated SwiftPM manifests and recognized DerivedData build intermediates/indexes are reviewable after shutdown. Archives, simulators, device data, package repositories and CocoaPods data are inventory only. |
| `chrome`, `electron` | Chrome and Canary standard profile caches and exact known caches under Notion, Figma, Bruno, Spotify, Steam and Codex. The scanner uses the spelling on disk for Bruno and TypeScript so case-insensitive volumes do not produce duplicate findings. Only regenerable named cache directories are eligible after shutdown. Sessions, web storage and offline data are protected. Codex runtimes are inventoried separately. |
| `logs`, `misc` | User and registered app logs, node-gyp, TypeScript, updater caches, wallpapers, Downloads and opt-in Trash are inventory only. |
| `system` | APFS roles, VM, Preboot, Recovery, System and snapshot counts where available. No snapshot deletion, APFS repair or system changes. |

## Configuration and history

`dsm config show` displays effective settings without creating files. `dsm config init` creates a private file without overwriting one. The default file is `~/Library/Application Support/developer-storage-manager/config.json`. Use `--config /absolute/path/config.json` to select another file, including during initialization. History lives in a sibling `history/` directory. The newest 100 apply records are retained by default. No history is written for stats, scans or previews.

```json
{
  "schemaVersion": 1,
  "projectRoots": [],
  "additionalApplicationRoots": [],
  "extensionRoots": [],
  "excludedPaths": [],
  "disabledProviders": [],
  "thresholds": {
    "minCandidateBytes": 104857600,
    "largeFileBytes": 524288000,
    "oldLogDays": 30,
    "staleProjectDays": 60,
    "dartCacheRecommendationBytes": 1073741824
  },
  "concurrency": 4,
  "historyRetention": 100
}
```

Use absolute, normalized paths without tilde, traversal or globs. Exclusions cover descendants. Configuration can narrow scope and add discovery roots. It cannot turn a protected path into a cleanup target. Concurrency ranges from 1 to 16. Size thresholds are bytes. Smaller items stay visible so they can be reviewed. The Dart recommendation threshold defaults to 1 GiB. Project staleness is a heuristic.

### Automation

`--json` produces one stdout document. Diagnostics go to stderr. The version 1 envelope contains `schemaVersion`, `command`, `timestamp` (UTC), `scope`, `result`, `warnings`, `errors` and `partial`. Unknown byte counts are `null`. Treat report paths and saved plans as private.

- Stats returns `containers`, `volumes`, `coverage`, `inventory`, `links` and `largeFiles`.
- Scan adds `candidates`, `providerResults`, `totalsByVolumeAndRisk` and `totalsByProviderAndRisk` to the disk summary. Candidates include stable IDs, volume, path, estimated bytes, measurement source/status, confidence, risk, readiness, reason, effects, preconditions and fingerprint.
- Clean returns `planId`, `dryRun`, selected candidates, totals, `actions` and container `metrics`. Apply results record success, skipped, failed or cancelled. A failed native operation can leave the change status unknown. History excludes candidate paths, commands, file contents and subprocess output.

| Exit | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Fatal internal failure |
| 2 | Invalid usage, selection, configuration, plan or unsupported platform |
| 3 | Partial coverage or incomplete apply |
| 4 | Cancelled, possibly after changes |

## Limits and verification

Only use this tool on trusted, quiescent trees. Component checks, canonical paths, inode checks, Finder metadata checks and non-following individual unlink/rmdir operations reduce race exposure. Pure Node.js cannot eliminate filesystem races or detect every open file, custom profile, relocated installation or concurrent tool. Privacy controls, excluded subtrees, symlinks, hard links, unfamiliar layouts and missing permissions can restrict eligibility. Restricted native probes depend on macOS `sandbox-exec`. Unsupported commands or unavailable sandboxing may leave only inventory. Native maintenance can fail partway through if a tool needs additional access. No privileges are requested.

The CLI does not run Flutter clean, Pub clean, CocoaPods clean, pnpm/Yarn store pruning, SDK removal, Docker system/volume prune or arbitrary scripts. It does not replicate macOS Storage categories, relocate data or repair disks. Ordinary operation is offline. Reinstalling tools or dependencies later may require network access.

```sh
npm run typecheck
npm run lint
npm test
npm run test:coverage
npm run build
npm pack --dry-run
```

Tests use temporary directories, synthetic allocation and APFS data, fake processes, injected command responses and a fake executable. Apply tests operate on isolated fixtures. For a live macOS smoke test use read-only commands such as `node dist/cli.js stats --json`. Native cleanup against real tools is outside the automated test suite.

## License

Released under the [MIT License](LICENSE).
