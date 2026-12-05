import type { Reporter, TestCase, TestResult, FullResult, TestError } from "@playwright/test/reporter";
// Deliberately omit raw Playwright errors/call logs: fill() and mail URLs can contain secrets.
export default class PrivateReporter implements Reporter {
  onTestEnd(test: TestCase, result: TestResult) {
    console.log(JSON.stringify({ test: test.titlePath().slice(1).join(" / "), status: result.status, durationMs: result.duration,
      failures: result.errors.map((error) => ({ location: error.location ? `${error.location.file}:${error.location.line}` : undefined, message: error.message?.split("\n").find((line) => /\.spec\.ts:\d+/.test(line))?.trim().replace(/\(.*\)/, "") ?? "See the named test and assertion; sensitive diagnostics are suppressed" })) }));
  }
  onError(error: TestError) { console.error(JSON.stringify({ status: "runner-error", category: error.message?.match(/No tests found|webServer|SyntaxError|TypeError|ReferenceError|Cannot find module|EADDRINUSE|ENOMEM|ENOSPC|global timeout/g) ?? ["unclassified"], line: error.location?.line, message: "Browser launch, server startup or configuration failed; private diagnostics remain suppressed." })); }
  onEnd(result: FullResult) { console.log(JSON.stringify({ browserSuite: result.status, durationMs: result.duration })); }
}
