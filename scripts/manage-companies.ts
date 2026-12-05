// Shared credentials cannot attribute a human decision. Do not accept passwords or session cookies on the CLI.
console.error(JSON.stringify({ status: "blocked", message: "Shared-credential curation is disabled. Sign in to /curation using an individually authorized account; see docs/curator-operations.md. No command was executed." }));
process.exitCode = 1;
