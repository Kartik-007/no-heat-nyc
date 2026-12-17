// The fixed set of labels a provider failure is counted under (lib/server/providers.ts classifyProviderError): the HTTP
// statuses we name, a status class, or what happened without a status. Shared with lib/server/usage.ts, whose allowlist
// enumerates one durable counter per provider and label. Add a label here only together with the classifier.
export const KNOWN_STATUS = ["400", "401", "402", "403", "404", "408", "413", "429", "432", "433", "500", "502", "503", "504", "529"] as const;
export const ERROR_LABELS = [...KNOWN_STATUS, "4xx", "5xx", "timeout", "network", "stream", "keyless", "nokey", "other"] as const;
export type ErrorLabel = (typeof ERROR_LABELS)[number];
export const PROVIDERS = ["tavily", "claude"] as const;
