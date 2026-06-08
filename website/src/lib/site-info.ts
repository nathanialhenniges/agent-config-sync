// ============================================================================
// SITE CONFIGURATION
// ============================================================================
// NOTE: `siteConfig.url` is a placeholder (acs.example.com). Set it to your
// real deployed domain before publishing — it is used for SEO, sitemaps, and
// social card URLs. Optional social links are hidden by setting href to "".
// ============================================================================

// ---------- Basic Site Config ----------
export const siteConfig = {
  name: "acs",
  description:
    "One config. Many AI tools. Zero pain. Sync Skills, MCP servers, Agents & Commands across Claude Code, Cursor, OpenCode, and Codex with a single command.",
  shortDescription: "One config. Many AI tools. Zero pain.",
  url: "https://acs.example.com",
  locale: "en_US",
  keywords: [
    "acs",
    "AI coding tools",
    "Claude Code",
    "Cursor",
    "OpenCode",
    "Codex",
    "MCP server sync",
    "AI Skills sync",
    "config synchronization",
    "developer tools",
    "CLI tool",
    "vibe coding",
    "AI development",
    "configuration management",
  ],
  ogImage: "/og-image.png",
  twitterHandle: "",
};

// ---------- GitHub Config ----------
export const githubConfig = {
  username: "B0llerwagen",
  repo: "agent-config-sync",
  get url() {
    return `https://github.com/${this.username}/${this.repo}`;
  },
  get docsBase() {
    return `${this.url}/tree/main/website`;
  },
  get issuesUrl() {
    return `${this.url}/issues/new?labels=feedback,documentation&template=feedback.md`;
  },
};

// ---------- Author Config ----------
export const authorConfig = {
  name: "B0llerwagen",
  website: "https://github.com/B0llerwagen",
  email: "",
  github: `https://github.com/${githubConfig.username}`,
};

// ---------- Social Links Config ----------
// Set href to empty string "" to hide a social link
export const socialLinksConfig = {
  github: {
    label: "GitHub",
    href: `https://github.com/${githubConfig.username}`,
  },
  twitter: {
    label: "X (Twitter)",
    href: "",
  },
};

// ---------- Footer Config ----------
export const footerConfig = {
  description: {
    en: "Sync your AI coding tool configurations with a single command. Keep Skills and MCP servers in perfect harmony across Claude Code, Cursor, OpenCode, and Codex.",
    zh: "一条命令同步你的 AI 编程工具配置。让 Skills 和 MCP servers 在 Claude Code、Cursor、OpenCode 和 Codex 之间保持完美和谐。",
  },
  links: [
    {
      label: "B0llerwagen",
      href: authorConfig.website,
    },
    {
      label: githubConfig.username,
      href: authorConfig.github,
    },
    {
      label: "About Author",
      href: authorConfig.github,
    },
  ],
  copyright: {
    holder: siteConfig.name,
    license: "MIT",
  },
};

// ---------- Banner Config ----------
export const bannerConfig = {
  storageKey: `${siteConfig.name.toLowerCase().replace(/\s+/g, "-")}-banner`,
  text: {
    en: `🚀 ${siteConfig.name} v1.0 is here! Sync your AI tools effortlessly.`,
    zh: `🚀 ${siteConfig.name} v1.0 发布！轻松同步你的 AI 工具。`,
  },
  linkText: {
    en: "Star us on GitHub",
    zh: "在 GitHub 上 Star 我们",
  },
};

// ---------- Legacy Exports (for backward compatibility) ----------
export const supportEmail = authorConfig.email;
