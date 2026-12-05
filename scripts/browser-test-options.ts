export function browserTestOptions(args: string[]) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (/^--project=(desktop-chromium|desktop-webkit|mobile-webkit)$/.test(arg) || arg === "--list") continue;
    if ((arg === "-g" || arg === "--grep") && args[index + 1]?.length <= 200 && args[index + 1].length > 0 && !args[index + 1].startsWith("-")) { index++; continue; }
    throw new Error("Only project, grep and list selectors are allowed; private browser diagnostics cannot be overridden");
  }
  return args;
}
