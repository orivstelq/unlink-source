# Release validation

## Discovery regression

Earlier mobile WebKit reports recorded a timeout in the visual capture step and a failure in the browser-error assertion. The test reporter preserves failure locations while excluding raw diagnostics that could include authentication material. The historical exception text is unavailable. Fresh baseline runs with synthetic accounts and a redacted event trace showed successful Discovery responses, expected guest-session responses, and request cancellations during navigation. The historical browser exception did not recur in those traced runs.

The Discovery journey now waits for the interactive theme control, confirms the applied theme, and waits for fonts and layout before measuring or capturing each viewport. Diagnostic screenshots use one pixel per CSS pixel. The journey still captures the same screens and checks keyboard navigation, accessibility, layout, history, privacy, and browser errors. It checks for browser errors through the final deletion request. The remediation is confined to the test harness.

Run the same journey independently in each browser project from the local test setup in the README.

```sh
npm run test:e2e -- --project=desktop-chromium --grep 'discovery interfaces: real Explore'
npm run test:e2e -- --project=desktop-webkit --grep 'discovery interfaces: real Explore'
npm run test:e2e -- --project=mobile-webkit --grep 'discovery interfaces: real Explore'
```

Desktop WebKit is opt-in to keep the default browser suite unchanged. An earlier broad suite reached its configured time limit. The release qualification covers the affected Discovery journey and the focused checks recorded below.

## Results

- Discovery passed three consecutive targeted runs in desktop Chromium, desktop WebKit, and mobile WebKit. The grouped mobile WebKit regression also passed.
- TypeScript, ESLint, the production build, and all 234 unit checks passed after the remediation.
- The source review also passed 256 local database and HTTP checks, migration checksum and schema drift checks, the operations integration test, and 13 isolated video-worker probes. These were recorded before the browser harness patch.
- Playwright WebKit is the browser engine used for the regression. Native Safari device acceptance is outside this publication run.
