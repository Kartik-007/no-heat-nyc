// The six languages the action pack can be written in. Shared by the form (client) and request validation (server).
export const LANGUAGES = ["English", "Español", "中文", "বাংলা", "Русский", "Kreyòl"] as const;
export type Language = (typeof LANGUAGES)[number];

export function isLanguage(v: unknown): v is Language {
  return typeof v === "string" && (LANGUAGES as readonly string[]).includes(v);
}
