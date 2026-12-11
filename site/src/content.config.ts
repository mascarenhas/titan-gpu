import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";

const docs = defineCollection({
  loader: glob({
    pattern: "**/*.md",
    base: "./.generated/docs/doc",
    generateId: ({ entry }: { entry: string }) => entry.replace(/\\/g, "/").replace(/\.md$/, ""),
  }),
});

const skill = defineCollection({
  loader: glob({
    pattern: "SKILL.md",
    base: "./.generated/docs/skills/titan-gpu",
    generateId: () => "titan-gpu",
  }),
});

// ../CHANGELOG.md, staged by scripts/fetch-sources.mjs (never hand-copied).
const changelog = defineCollection({
  loader: glob({
    pattern: "CHANGELOG.md",
    base: "./.generated/docs",
    generateId: () => "changelog",
  }),
});

export const collections = { docs, skill, changelog };
