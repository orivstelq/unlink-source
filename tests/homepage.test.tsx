import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const entryStyles = [
  new URL("../src/app/entry.module.css", import.meta.url).href,
  new URL("../src/components/app-navigation.module.css", import.meta.url).href,
];
const css = registerHooks({
  load(url, context, nextLoad) {
    if (entryStyles.includes(url)) {
      return { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) })", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
const { EntryView } = await import("../src/app/entry-view");
css.deregister();

test("the public entry renders without browser APIs and keeps the synthetic preview separate", () => {
  const html = renderToStaticMarkup(<EntryView signedIn={false}/>);

  assert.match(html, /aria-label="Unlink homepage"/);
  assert.match(html, />Beta</);
  assert.match(html, /href="#app-main">Skip to content/);
  assert.match(html, /<main id="app-main" tabindex="-1"/);
  assert.match(html, /Request an invite/);
  assert.match(html, /Redeem an invite/);
  for (const route of ["/feed", "/rooms", "/explore", "/interviews", "/insider", "/sign-up", "/sign-in"]) {
    assert.ok(html.includes(`href="${route}"`));
  }
  assert.ok(html.includes('href="#request-invite"'));
  assert.doesNotMatch(html, /Our Promise|LOCAL PREVIEW|your\.space|Publish locally/);
});

test("invite requests require a configured mailbox and preserve the redeem flow", () => {
  const variable = "UNLINKED_BETA_CONTACT_EMAIL";
  const previous = process.env[variable];
  try {
    delete process.env[variable];
    const closed = renderToStaticMarkup(<EntryView signedIn={false}/>);
    assert.match(closed, /Invite requests are currently closed/);
    assert.doesNotMatch(closed, /mailto:/);
    process.env[variable] = "invites@example.test";
    assert.match(renderToStaticMarkup(<EntryView signedIn={false}/>), /mailto:invites@example\.test\?subject=Unlink%20beta%20invite/);
    process.env[variable] = "invites@example.test?bcc=another@example.test";
    assert.doesNotMatch(renderToStaticMarkup(<EntryView signedIn={false}/>), /mailto:/);
  } finally {
    if (previous === undefined) delete process.env[variable];
    else process.env[variable] = previous;
  }
});

test("a signed-in entry uses the Feed destination", () => {
  const html = renderToStaticMarkup(<EntryView signedIn/>);
  assert.match(html, /aria-label="Unlink Feed"/);
  assert.match(html, />Open Feed</);
  assert.doesNotMatch(html, />Sign in</);
});
