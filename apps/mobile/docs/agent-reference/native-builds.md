# Mobile native builds and updates

Read for native dependencies, build variants, EAS updates, or release validation.
The device smoke below is a shipping recommendation, not a mandatory native-release
gate or a gate for routine edits. Report whether it was run without implying that
an unrecorded run passed.

EAS files live in this app directory. Run EAS commands from `apps/mobile`, not the
monorepo root. `eas.json` pins the root Bun version, builds the `internal` profile as
the stable Android APK, `alpha` as the alpha variant (Android APK, iOS app-store build
for the Alpha TestFlight app), and reserves `production` for stable TestFlight/store
builds.
Build numbers are local (`appVersionSource: "local"`): `build-code.js` holds one
build code that `app.config.js` writes into both `ios.buildNumber` and
`android.versionCode`, bumped by hand in the release commit. Never re-enable
`autoIncrement` — with a local source EAS rewrites `app.json` on the builder and the
bump is discarded. `submit.production` and `submit.alpha` pin each app's numeric
`ascAppId`; EAS holds the
App Store Connect API key — never download, commit or paste it. Keep
`credentials.json` local and ignored. `assert-release-config.ts` (static, cheap)
stays in the test command.

**`runtimeVersion` is `fingerprint`, not `appVersion`.** Under `appVersion` the runtime
version was pinned to the hand-written `version` field, which a build-code bump never
touches — so a build carrying new native modules kept the runtime version of the build
before it, and `eas update` would happily serve JS calling native methods that binary
does not have. `fingerprint` derives it from everything shaping the native runtime
instead. **No `.fingerprintignore` is needed**: `@expo/fingerprint` asks the VCS whether
each workflow marker is ignored (`ProjectWorkflow.resolveProjectWorkflowAsync`), and
because `ios/` and `android/` are gitignored here it resolves to `managed` and hashes
neither tree — locally-built and EAS-built binaries land on the same runtime version.
Verify with `createFingerprintAsync(process.cwd())` and check `sources` for hashed
native-tree entries. Ignored `ios`/`android` roots may appear as `bareNativeDir`
markers with `hash: null`; their contents must not be hashed. Do not surface
`Updates.runtimeVersion` in the UI — it is an opaque hash now.

Android's `UpdatesConfiguration.getRuntimeVersion()` opens `assets/fingerprint`
with no try/catch (iOS returns nil). The Gradle task that writes that asset does
not take `app.json` as an input, so a policy switch to `fingerprint` plus an
incremental `rebuild:android` ships a binary whose Application.onCreate dies
with `FileNotFoundException: fingerprint`. Debug/dev-client never loads an EAS
Update — Metro serves JS — so `plugins/with-dev-client-updates.js` sets
`expo.modules.updates.ENABLED=false` on the debug manifest (`getIsEnabled` is
checked before the file open) and makes `create*UpdatesResources` out of date
when the asset is missing, so a local release build cannot repeat the crash.

## App identities

The locally built dev client and the EAS `internal` APK have to sit on one phone
at once, and they cannot share a package name: one is signed with
`~/.android/debug.keystore`, the other with the EAS project keystore, and Android
refuses to install either over the other (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`).
So the development variant takes a `.dev` suffix and its own name and scheme.

**Alpha mirrors the desktop variants.** The `alpha` EAS profile builds
`APP_VARIANT=alpha` on both platforms: `<release id>.alpha`, "SuperOne Alpha",
`superone-alpha://`, the desktop alpha's badged icon (`assets/icon-alpha.png`, from
`assets/brand/make-alpha-icon.py`), EAS channel `alpha`, pointer
`mobile/<platform>/alpha/latest.json`.
On iOS it is its own App Store Connect app, TestFlight only; the release bundle id
is the stable app (TestFlight now, App Store at launch). It is where phone changes
that need an alpha desktop ship. One application id on two channels would not do:
a stable install that auto-updates into a build requiring an unreleased desktop
cannot connect, an Android `versionCode` cannot be downgraded, and on iOS a
TestFlight binary and its App Store submission are the same upload with the same
baked channel. A separate id also lets one phone pair with an alpha and a stable
desktop at once (each app keeps its own pairings).

The stable track's guard is `assertStableDesktopServesPhone` in
`scripts/publish-mobile-update.ts`, run as `--check-stable-floor` before any
stable binary is queued: it fails when `MIN_PHONE_DESKTOP_VERSION`
(`packages/relay-client/src/phone-version.ts`) is above the version in
`stable/desktop-mac.yml`. Before the queue rather than at publish, because iOS
hands the build to TestFlight before its manifest exists. An Android `build_id`
re-publish (the rollback) is exempt.

`app-variant.js` is the only copy of that rule. `app.json` stays the base config
*and the release identity*, so every static assertion in
`assert-release-config.ts` keeps reading the JSON directly; `app.config.js` is a
thin overlay Expo hands `app.json` to, and it only rewrites the identity when
`APP_VARIANT` names a variant (`development`, `alpha`). Everything else — updates URL, permissions, plugins,
the runtime-version policy — is deliberately shared, so the dev client exercises
the same native surface the release build ships.

- Both entry points set the variable, and both are covered rather than trusted:
  `eas.json`'s `development` profile through `env`, and local rebuilds through
  `baseRebuildEnv()` in `scripts/rebuild-dev-client.ts`. Dropping either one
  rebuilds the *release* application id and the install fails with a signature
  error that reads like a broken build. `assert-release-config.ts` asserts the
  split still produces different ids and different schemes.
- **The scheme splits too.** Two installed builds both answering `superone://`
  raise an Android disambiguation chooser on every deep link, and the Maestro
  suite cannot answer a chooser. The dev variant answers `superone-dev://`;
  `parsePreviewRoute` accepts both, and `.maestro/helpers/open-scenario.yaml`
  uses the dev one. Pairing is unaffected — that path is the in-app camera and
  the paste field, not the OS deep link.
- `scripts/maestro.ts` always targets the dev identity, because that suite needs
  Metro and the dev launcher. It imports `devApplicationId` rather than
  re-appending the suffix; a second copy drifts, and the symptom is a UI suite
  silently driving the wrong app.
- Importing `app-variant.js` from TypeScript needs the **explicit `.js`
  extension**. Without it bun resolves the sibling `app-variant.d.ts` first and
  erases the import as type-only, leaving the binding `undefined` at runtime
  while `tsc` stays green.
- Changing the application id is a native change: rebuild with `--clean`. The
  previously installed build keeps the old id, so it has to be uninstalled once
  — after that the two coexist permanently.

## Push notifications

`expo-notifications` (config plugin in `app.json`) gives the phone an Expo push
token for bots that need the user (`src/push/`, docs/features/bots.md §Reaching
the user). Adding it needs a new binary; a JS update alone does nothing. iOS
gets the push entitlement from the plugin and EAS-managed APNs credentials;
Android needs FCM credentials uploaded to the EAS project. Simulators return no
token, so registration reports `unavailable` there.

## Native-binary updates

EAS Update swaps the JS bundle; anything touching the native runtime needs a new
binary, and neither store gives us a push. So the app polls a manifest published
beside the desktop releases and acts on it (`src/updates/`).

```
mobile/android/superone-v<version>-build<N>.apk         stable APK, immutable
mobile/android/latest.json                              stable pointer — rollback is one re-point
mobile/android/alpha/superone-v<version>-build<N>.apk   alpha APK, immutable
mobile/android/alpha/latest.json                        alpha pointer
mobile/ios/latest.json        numbers + a TestFlight link; iOS installs nothing itself
mobile/ios/alpha/latest.json  the same for the Alpha TestFlight app
```

The pointer an install reads follows its baked EAS channel (`alpha` → alpha,
anything else → stable) in `src/updates/update-ports.ts`. Both tracks share the
build code counter; the track directory and the `mobile/<platform>-alpha/…` tags
keep equal numbers apart. Each app's public TestFlight link is a repository variable
(`TESTFLIGHT_URL_STABLE` / `TESTFLIGHT_URL_ALPHA`) that `release-mobile.yml` writes
into that app's manifest; the app reads it from there at runtime, so changing a
link needs no binary, only the next run. While the alpha link is unset, alpha iOS
builds still submit but publish no manifest.

Each newly tagged Android build also gets a GitHub Release on that tag (alpha
as prerelease, never marked Latest) carrying the APK, the desktop floor read
from the build's own `phone-version.ts`, and its SHA-256. It is an archive and
a first-install source, not an update source: anything that needs "the current
APK" — in-app updates, a desktop download link or QR code — reads the track's
R2 pointer, because GitHub has one Latest badge and the desktop holds it.

Key layout, parsing and the verdict rule live in `@superone/shared/mobile-updates` —
one copy, because `scripts/publish-mobile-update.ts` writes exactly what the app reads.
`.github/workflows/release-mobile.yml` drives an EAS build per platform (`android_profile`
`internal` → stable APK, `alpha` → alpha APK; `ios_profile` `alpha` / `production` → that
app's TestFlight; both default to `alpha`; `platform=both` is one dispatch),
downloads the artifact and runs that script; it needs an `EXPO_TOKEN` secret and defaults
`dry_run` to true.

A local Android APK can replace that EAS build. `eas build --local --platform android --profile alpha` (stable: `internal`) uses the same profile and the EAS project keystore, so the result installs over that track's app. `expo run:android` does not. The file is not an EAS artifact URL. `scripts/stage-local-android-apk.ts` puts it on a draft Release under `staging/android-apk/` — not `v*`, not `mobile/*`, and not an asset of the desktop Release — and `release-mobile.yml`'s `apk_url` downloads it. Before publish, the runner reads the binary manifest and refuses a package, version name or version code that is not the checkout's. It does not read the signing certificate. iOS has no local path; an `apk_url` there fails before EAS. The release procedure is `.agents/skills/release/references/mobile.md`.

JS-only changes go out through `.github/workflows/update-mobile.yml` instead — `eas
update`, one publish per platform because the channels differ (`alpha` on both, or
stable: Android `internal`, iOS `production`). The alpha identity is part of the
fingerprint, so the workflow resolves the config with `APP_VARIANT=alpha` when
targeting the `alpha` channel. Its one job beyond the publish is the **runtime
guard**: `eas update` computes the fingerprint from the checkout and publishes even when
no shipped build has that runtime, so the workflow first asks
`eas build:list --fingerprint-hash <hash> --channel <channel> --status finished` per
platform and fails on a miss — that change needs `release-mobile.yml` first. The
default `dry_run: true` runs the guard and `expo export` without publishing. Installed
apps pick an update up on the next launch and apply it on the launch after that; there
is no in-app `checkForUpdateAsync`.

- **Rollback is `build_id` on either platform.** It republishes that EAS build's
  numbers with `--rollback` and skips the floor check. Android uploads nothing new
  (the APK key is immutable); iOS skips build and submit, so it only stops the
  update prompt — TestFlight itself still offers its newest build until that build
  is expired in App Store Connect.
- **The floor (`minSupportedBuildCode`) is the one move with no client-side way back.**
  It is inherited unless a number is typed into the workflow, `<= buildCode` is enforced
  on both sides, and the *hard gate is checked before the dismissal* so saying "Later"
  once can never buy past it. Lowering it is deliberately still allowed — that is how a
  floor set too high gets undone.
- **An unparseable or future-`schemaVersion` manifest must read as "no update"**, never
  as an error and never as a gate. Publishing schema 2 must not brick schema-1 builds.
  Same for any non-200: `dl.super-one.dev` answers 404 for a prefix nothing has been
  published to yet.
- **`UpdateGate` mounts in `App.tsx`**, not `mobile-overlays.tsx`. `App.tsx` already
  holds `mobileKv` (so the "never import the encrypted store from a hook" rule costs no
  prop drilling), `mobile-app.tsx` is long enough, and the overlays render inside the
  shell's `SafeAreaView` — which would leave pairing and onboarding reachable underneath
  a gate meant to stop everything. Children stay mounted under it; unmounting would cost
  a full relay reconnect for a state only an install can leave.
- **`UpdateDownloadError` lives in `update-download-state.ts`, not beside the ports.**
  `use-update-check` imports `UpdatePorts` type-only; a value import would drag
  `expo-updates`, `expo-intent-launcher` and `expo-application` into every jest suite
  that mounts the gate, and a suite that cannot load reports as *missing* tests.
- **The install intent needs both `data` and `type`.** expo-intent-launcher calls
  `setDataAndType` when it has both; the documented `ACTION_VIEW` + URI-only recipe
  leans on the file provider returning a MIME type for `.apk`, which many devices do
  not, leaving the intent unresolvable. `expo-file-system` already registers a provider
  covering `Paths.cache`, so no `FileProvider` of our own and no `<queries>` entry
  (package visibility gates resolve/query, not launching).
- **The install result is meaningless.** `startActivityForResult` returns as soon as the
  installer appears, and a successful self-update kills this process. Treat "launched"
  as terminal; never gate UI on the promise's value.
- **`REQUEST_INSTALL_PACKAGES` is not enough** — Android 8+ also needs a per-source
  "install unknown apps" toggle, so the failure path offers
  `MANAGE_UNKNOWN_APP_SOURCES`. And `android.permissions` is additive across *every*
  Android profile, so it rides along in the `production` AAB: fine while production is
  TestFlight-only, a Play policy problem before the first store submission.
- **A locally built dev client cannot be updated over.** `expo run:android` signs with
  `~/.android/debug.keystore` while EAS signs with the project keystore, so the R2 APK
  fails with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. `canSelfInstall` is false there
  (`Updates.isEnabled` is false in a dev client), and the checker stays silent on
  Android rather than nagging a developer to install something that cannot install.
- **Progress needs the legacy download API.** The new `File.downloadFileAsync`'s
  `DownloadOptions` is `{ headers, idempotent }` — no callback. `expo-file-system/legacy`
  `createDownloadResumable` reports bytes and takes `md5: true`, which hashes natively
  during the download instead of blocking the JS thread on `File.md5` over 100 MB.
  `totalBytesExpectedToWrite` is `-1` without `Content-Length`; fall back to the
  manifest's size rather than dropping to an indeterminate bar.

Preview every state at `superone://native-preview?page=Update` — a hard gate, a failed
checksum and an installer Android refused to open are not states you can reach by hand
without publishing a broken manifest.

**`t()` has no interpolation, and the `en` map is not identity.** Any string carrying a
number needs a static translatable sentence plus its own `<Text>` (`update-format.ts`
holds those fragments). And `en` applies the desktop's Title Case — `t('Try again')`
renders `Try Again`, so component tests must assert the *rendered* string.

**Recommended device smoke.** The release workflow does not run it, but a native
release is worth one release-mode smoke on a physical iPhone and a physical Android
(pair by camera QR, stream + stop, Pinyin IME,
one sheet of each kind, 10 s airplane-mode flap, terminal `pwd`, one image attach, one
received file, iPad rotation with a sheet open) plus a single RSS sanity run of the
200-turn corpus under 250 MB — tighten `CHAT_WINDOW` (8 initial / 40 mounted turns,
`packages/chat-view/src/chat-window.ts`) if it is over. Record the
result as a short Markdown note under gitignored `docs/temp/`. Screenshots and videos
never enter git.

Needs a **dev client** (`bun run rebuild:mobile:ios` / `rebuild:mobile:android`),
not Expo Go. That script builds chat-view, runs `expo prebuild`, then `expo run`
with `LANG=en_US.UTF-8`. After changing native dependencies or config plugins,
pass `--clean` so the ignored `ios/` / `android/` trees are not reused with stale
Info.plist entries or pods. `--no-bundler` skips Metro when `dev:mobile` is
already running.

CocoaPods crashes with `Encoding::CompatibilityError` under this repo's default
shell locale. The rebuild script sets `LANG` / `LC_ALL` for you. If you invoke
`pod install` or `expo run:ios` by hand, prefix both with
`LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8`; without it `expo run:ios` exits on its own
`pod install` before xcodebuild ever starts, which reads as a successful no-op.

**Drawing.** `react-native-svg` covers gradients and masks over measured text.
`@shopify/react-native-skia` (with `react-native-reanimated` and the
`react-native-worklets/plugin` babel plugin, which must stay last) covers
anything needing a real canvas — currently the `max` effort easter egg's particle
fire, which needs `BlendMode.Plus`. RN views composite with plain alpha, so
overlapping particles can only get muddier, never hotter; that is why the
easter egg is not pure `Animated`. Skia work belongs in immediate mode
(`Skia.PictureRecorder` inside `useDerivedValue`) with the expensive part
precomputed on the JS thread — see `src/fire-sim.ts` and `src/ui/fire-embers.tsx`.
Adding these was a native dependency change: changing these native dependencies requires a
dev-client rebuild, not just a Metro restart. The same applies to
`expo-media-library` (Save to Photos in the file preview): its config plugin writes
the add-only photo-library usage string, and `app.json` blocks the read-side Android
media permissions it would otherwise request.


## Voice native runtime

Foreground voice pins `react-native-webrtc` 124.0.6 with
`@config-plugins/react-native-webrtc` 13.0.0 (Expo 54), plus
`react-native-incall-manager` 4.3.0 for audio focus and routing. The WebRTC plugin
sets microphone usage text; Android declares Bluetooth connect access for headset
routing. Permission prompts occur only on explicit voice start. No background
voice entitlement/service is added.
Keep the camera and image-picker microphone usage strings enabled as well:
image-picker's `microphonePermission: false` adds a manifest removal that defeats
WebRTC's `RECORD_AUDIO`. Verify the complete plugin chain using
`scripts/voice-native-config.test.ts`; old ignored native trees need `--clean`.

A new iOS/Android binary is required. Existing binaries without either native
module disable voice rather than attempting a WebView or JS media fallback.
The fingerprint includes both native modules and the config plugin; ignored
native build trees remain excluded. Rebuild the dev client and create fresh EAS
binaries for delivery; an OTA update alone cannot add these modules. A native
compile does not validate actual microphone capture, Bluetooth routing or mobile
Codex service connectivity. See the [acceptance matrix](../../../../docs/features/mobile-codex-realtime-voice.md#acceptance).
