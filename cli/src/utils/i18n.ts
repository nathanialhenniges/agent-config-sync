/**
 * i18n Utilities - Lightweight string lookup
 *
 * Design Principles:
 * - Single Responsibility: Handles only string lookup
 * - High Cohesion: All string-lookup logic in one module
 * - Low Coupling: No external dependencies except the bundled en.json
 * - DRY: Single translate function with parameter interpolation
 *
 * Note: acs is English-only. The lookup mechanism is kept so strings live in
 * en.json rather than being inlined throughout the codebase.
 */

import enTranslations from "@src/locales/en.json";

/**
 * Translation data structure
 */
type Translations = typeof enTranslations;

const langTranslationsMap = {
  en: enTranslations,
} as const satisfies Record<string, Translations>;

/**
 * Supported languages (English only)
 */
export type Language = keyof typeof langTranslationsMap;

export const langs = Object.keys(langTranslationsMap) as Language[];

/**
 * Loaded translations
 */
let translations: Translations = enTranslations;

/**
 * Detect system language.
 *
 * acs is English-only, so this always resolves to "en".
 *
 * @returns Always "en"
 */
export function detectSystemLanguage(): Language {
  return "en";
}

/**
 * Load translations for a specific language
 *
 * @param lang - Language code to load (only "en" is supported)
 * @throws Error if language is unsupported
 */
export async function loadLanguage(lang: Language): Promise<void> {
  if (lang !== "en") {
    throw new Error(`Unsupported language: ${lang}`);
  }

  translations = langTranslationsMap[lang];
}

/**
 * Set language (alias for loadLanguage for better DX)
 *
 * @param lang - Language code to set (only "en" is supported)
 */
export async function setLanguage(lang: Language): Promise<void> {
  await loadLanguage(lang);
}

/**
 * Get current language
 *
 * @returns Always "en"
 */
export function getCurrentLanguage(): Language {
  return "en";
}

/**
 * Get nested value from object using dot notation
 *
 * @param obj - Object to traverse
 * @param path - Dot-separated path (e.g., "common.yes")
 * @returns Value at path or undefined
 */
function getNestedValue(obj: Translations, path: string): string | undefined {
  const keys = path.split(".");
  let current: Translations | Record<string, string> | string | undefined = obj;

  for (const key of keys) {
    if (current === undefined || current === null) {
      return undefined;
    }
    current = current[key as keyof Translations] as Record<string, string>;
  }

  return typeof current === "string" ? current : undefined;
}

/**
 * Interpolate parameters in translation string
 *
 * Replaces {paramName} with corresponding value from params object
 *
 * @param str - Translation string with placeholders
 * @param params - Parameter values
 * @returns Interpolated string
 */
function interpolate(
  str: string,
  params?: Record<string, string | number>,
): string {
  if (!params) {
    return str;
  }

  return str.replace(/\{(\w+)\}/g, (match, key) => {
    const value = params[key];
    return value !== undefined ? String(value) : match;
  });
}

/**
 * Translate a key to its English string
 *
 * Supports:
 * - Nested keys using dot notation (e.g., "commands.init.welcome")
 * - Parameter interpolation (e.g., "Found {count} skills")
 * - Fallback to key if string not found
 *
 * @param key - String key (dot-separated path)
 * @param params - Optional parameters for interpolation
 * @returns Looked-up and interpolated string
 *
 * @example
 * t("common.yes") // "Yes"
 * t("commands.sync.reading", { tool: "claude-code" })
 * // "Reading claude-code configuration..."
 */
export function t(
  key: string,
  params?: Record<string, string | number>,
): string {
  const translation = getNestedValue(translations, key);

  // Fallback to key if string not found
  if (translation === undefined) {
    return key;
  }

  return interpolate(translation, params);
}

/**
 * Initialize i18n
 * Call this once at application startup
 *
 * @param lang - Optional language override (only "en" is supported)
 */
export async function initI18n(lang?: Language): Promise<void> {
  await loadLanguage(lang || "en");
}
