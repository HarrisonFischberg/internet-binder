# Share extension checks

Run `ios/tools/share-smoke/run.sh <simulator-udid>` from the project root with a disposable iPhone simulator. This installs a test build with synthetic sender controls and writes to that simulator’s shared app library. The host passes fixtures through UIActivityViewController to the real extension. Normal public metadata settings apply. The temporary build path is printed at startup.

## Verification on iOS 27.2, iPhone 13 simulator, 2.4.5 (79)

- All three sender scenarios passed across runs. SQLite readback confirmed a recipe with three ingredients, two steps and the note entered before Done, a caption with three quantified exercises, and a link with three exercises from the attached screenshot. The screenshot record preserved its link and identified its source. The cold share chooser sometimes ignored a tap while animating. The harness now waits and retries if the chooser remains visible.
- All 721 JavaScript tests passed using Node 24.22.0, a clean lockfile install and serial execution. All four iOS bundle checks and all 129 Swift package tests passed. The latter include a 50-save SQLite reopen test using synthetic links, note validation and retry, duplicate handling, structured edits, and partial data.
- The full UI suite initially had 56 passes, eight failures and 19 skips. Six failures passed in focused reruns after adjusting test navigation, fixture timing and selectors. These included edit-sheet dismissal, cooking, map lookup, place correction, search and selection. Recipe and workout edits passed again on the final app build.
- Two UI checks remain unresolved. The notification banner did not appear for the tap test. The whole-library Play test expects a button absent from this working tree’s Library header. Skipped cases include opt-in screenshots and performance runs.
- This does not establish physical-device behavior, live Instagram or X share payloads, or recovery when iOS terminates the extension before the database write. Done confirms a readable local record. Cloud sync and notification delivery are separate.
