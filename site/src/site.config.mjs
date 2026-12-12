import fs from "node:fs";
import path from "node:path";
import { parseBookToc } from "@titan-lang/cassini/nav";
import { DOCS_BASE, SKILL_REPO_PATH, SKILL_ROUTE } from "./routes.mjs";

const ROOT = process.cwd();
const SOURCES = JSON.parse(fs.readFileSync(path.join(ROOT, "sources.json"), "utf8"));
// Written by scripts/fetch-sources.mjs on every build: the commit the staged docs come from.
const STAMP = JSON.parse(fs.readFileSync(path.join(ROOT, ".generated/sources.stamp.json"), "utf8"));

const DOCS_DIR = path.join(ROOT, ".generated/docs/doc");
const SKILL_PATH = path.join(ROOT, ".generated/docs", SKILL_REPO_PATH);
export const GRAMMAR_PATH = path.join(
  ROOT,
  ".generated/sources/vscode-titan/syntaxes/titan.tmLanguage.json",
);

export const REPO_URL = `https://github.com/${SOURCES.gpu.repo}`;
/** Commit every "view source" link points at (never a branch). */
export const SOURCE_SHA = STAMP.checkout.sha;
const VERSION = SOURCES.gpu.version;

export const MANUAL_TITLE = "titan-gpu Manual";

export const SITE = {
  brandName: "titan-gpu",
  projectLabel: "titan-gpu: Portable 2D/3D GPU for Titan",
  title: "titan-gpu — Portable 2D/3D GPU rendering for Titan, native and in the browser",
  description:
    "Portable render-pass 2D/3D GPU library for Titan: OpenGL 3.3 core / ES 3 natively with zero GL linker dependencies and WebGL2 in the browser with zero-copy titan-cui viewports.",
  logoSrc: "/assets/titan-logo.svg",
  version: VERSION,
  // Matches the rockspec constraint (`titan >= 0.6.6, < 0.7`).
  titanSeries: SOURCES.gpu.titanSeries,
  titanMinimum: SOURCES.gpu.titanMinimum,
  versionBadge: `v${VERSION}`,
  siteUrl: "https://gpu.titan-lang.dev/",
  siteLabel: "gpu.titan-lang.dev",
  licenseUrl: `${REPO_URL}/blob/${SOURCE_SHA}/LICENSE`,
  searchPlaceholder: "Search the titan-gpu manual and skill...",
  githubUrl: REPO_URL,
  // `?plain=1`: GitHub's Markdown source view (the rendered page duplicates /skill/).
  skillSourceUrl: `${REPO_URL}/blob/${SOURCE_SHA}/${SKILL_REPO_PATH}?plain=1`,
  navLinks: [
    { label: "Docs", href: `${DOCS_BASE}/`, matchPrefix: `${DOCS_BASE}/` },
    { label: "Examples", href: "/#examples", matchPrefix: "/#examples" },
    { label: "Agent Skill", href: SKILL_ROUTE, matchPrefix: SKILL_ROUTE },
    { label: "Changelog", href: "/changelog/", matchPrefix: "/changelog/" },
  ],
};

/** Props shared by every BaseLayout/DocsLayout instance. */
export const LAYOUT_PROPS = {
  brandName: SITE.brandName,
  projectLabel: SITE.projectLabel,
  logoSrc: SITE.logoSrc,
  versionBadge: SITE.versionBadge,
  navLinks: SITE.navLinks,
  githubUrl: SITE.githubUrl,
  siteUrl: SITE.siteUrl,
  siteLabel: SITE.siteLabel,
  licenseUrl: SITE.licenseUrl,
  searchPlaceholder: SITE.searchPlaceholder,
};

let cachedToc = null;

/**
 * Parses `doc/index.md` (`## Part … — …` tables) into the manual's parts,
 * sidebar, and reading order, with the agent skill appended as a final group.
 */
export function getManualToc() {
  cachedToc ??= parseBookToc({
    docsDir: DOCS_DIR,
    indexFile: "index.md",
    repoDocsPrefix: "doc",
    baseUrl: DOCS_BASE,
    overviewGroupTitle: "Manual Overview",
    overviewItemTitle: MANUAL_TITLE,
    partHeadingDepths: [2],
    partMatcher: /^Part(?:\s|\u2014|—)/i,
    formatEntry: ({ part, indexTitle }) => ({
      kicker: part.title.replace(/^Part\s+[IVXLCDM0-9]+\s*[—:-]\s*/i, "").trim(),
      badge: "",
      title: indexTitle,
    }),
    appendices: [
      {
        rel: `../${SKILL_REPO_PATH}`,
        repoRel: SKILL_REPO_PATH,
        absPath: SKILL_PATH,
        slug: "skill",
        href: SKILL_ROUTE,
        kicker: "Agent Skill",
        title: "Using titan-gpu (Agent Skill)",
        summary: "Operational guide for coding agents that write, review, or test titan-gpu applications.",
        fallbackPartTitle: "Agent Skill",
      },
    ],
  });
  return cachedToc;
}

/** Kicker shown above a manual page's H1. */
export function kickerFor(href) {
  for (const part of getManualToc().parts) {
    const entry = part.entries.find((e) => e.href === href);
    if (entry) return entry.kicker;
  }
  return `${MANUAL_TITLE} · ${SITE.versionBadge}`;
}
