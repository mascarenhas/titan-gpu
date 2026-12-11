/**
 * Maps repository-relative Markdown paths to site routes. Shared by the Astro
 * link rewriter and the docs/skill pages so every surface agrees on where
 * `doc/**.md`, the agent skill and the changelog live.
 */
export const DOCS_BASE = "/docs";
export const SKILL_ROUTE = "/skill/";
export const SKILL_REPO_PATH = "skills/titan-gpu/SKILL.md";
export const CHANGELOG_ROUTE = "/changelog/";
export const CHANGELOG_REPO_PATH = "CHANGELOG.md";

/** `doc/how-to/x.md` -> `/docs/how-to/x/`; `doc/index.md` -> `/docs/`; skill -> `/skill/`; changelog -> `/changelog/`. */
export function docsRouteForRepoPath(repoRel, fragment = "") {
  if (repoRel === SKILL_REPO_PATH) return `${SKILL_ROUTE}${fragment}`;
  if (repoRel === CHANGELOG_REPO_PATH) return `${CHANGELOG_ROUTE}${fragment}`;
  if (repoRel.startsWith("doc/") && repoRel.endsWith(".md")) {
    const slug = repoRel.slice("doc/".length, -".md".length);
    return slug === "index" ? `${DOCS_BASE}/${fragment}` : `${DOCS_BASE}/${slug}/${fragment}`;
  }
  return null;
}
