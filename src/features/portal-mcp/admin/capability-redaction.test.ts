import { expect, it } from "vitest";
import { redactDiagnosticText } from "./redaction";
it("redacts the runtime diagnostic credential header in HTTP and JSON logs", () => {
  for (const text of ['x-cu-launch-capability: abcdef-secret-value', '{"X-CU-LAUNCH-CAPABILITY":"abcdef-secret-value"}'])
    expect(redactDiagnosticText(text)).not.toContain("abcdef-secret-value");
});
