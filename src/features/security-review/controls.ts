export const ruleControls = {
  dependency: ["advisory"],
  secret: ["secret-scan"],
  access: ["protected-pages", "protected-apis"],
  data: ["classification", "access-policy", "encryption", "retention"],
  login: ["branded-login", "server-initiation", "safe-return", "callback", "protected-pages", "protected-apis"],
  "entra-sign-in": ["live-entra"],
  "chrome-login": ["live-chrome"],
} as const;

export const expressLoginControl = "csrf-protected-initiation";
const knownControls = [...new Set<string>([...Object.values(ruleControls).flat(), expressLoginControl])];

// Historical records may include free-form observation keys. Expose only scanner-defined IDs.
export function reportedFailedControls(controls: string[] | undefined) {
  return controls && knownControls.filter(control => controls.includes(control));
}
