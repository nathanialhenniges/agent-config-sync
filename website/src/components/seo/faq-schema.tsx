/**
 * FAQ Schema component for SEO rich snippets
 * Generates JSON-LD FAQPage structured data
 */

interface FaqItem {
  question: string;
  answer: string;
}

interface FaqSchemaProps {
  faqs: FaqItem[];
}

export function FaqSchema({ faqs }: FaqSchemaProps) {
  const schema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.answer,
      },
    })),
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
    />
  );
}

// Pre-defined FAQ items for acs (English)
export const acsFaqsEn: FaqItem[] = [
  {
    question: "Which tool should I use as the source?",
    answer:
      "We recommend Claude Code because it has the most complete feature set (Skills, MCP, Agents, Commands), clean JSON format, and is well-documented. However, you can use any supported tool as your source.",
  },
  {
    question: "Will acs overwrite my existing configs?",
    answer:
      "By default, Safe Mode only creates and updates—it never deletes. Your existing configs in target tools will be updated to match the source, but nothing is removed unless you use --prune mode.",
  },
  {
    question: "What happens if I edit configs directly in target tools?",
    answer:
      "Changes in target tools will be overwritten on the next sync. acs uses a unidirectional sync model: Source → Targets. Always edit in your source tool.",
  },
  {
    question: "Does acs work with monorepos?",
    answer:
      "Yes! Each project can have its own .acs.json. User-level configs (~/.acs.json) work globally across all projects.",
  },
  {
    question: "Is it safe to commit .acs.json to git?",
    answer:
      "Yes! The config file contains only tool names and sync preferences—no secrets or credentials. MCP configs with secrets should use environment variables like ${API_KEY}.",
  },
  {
    question: "Can I sync in both directions?",
    answer:
      "No, acs is unidirectional (source → targets). This is intentional to maintain a clear source of truth. To switch directions, run acs init and choose a different source tool.",
  },
  {
    question: "What's the difference between project-level and user-level?",
    answer:
      "Project-Level (.acs.json) contains team configs shared via git, scoped to one project. User-Level (~/.acs.json) contains personal global configs that work across all projects and are not shared.",
  },
  {
    question: "Will acs expose my secrets?",
    answer:
      "No! acs never expands environment variables, preserves variable references as-is, only converts syntax between formats, and doesn't read actual environment values.",
  },
];

// Alias for backward compatibility
export const acsFaqs = acsFaqsEn;
