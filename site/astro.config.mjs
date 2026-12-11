import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import { unified } from "@astrojs/markdown-remark";
import { createRemarkCassiniDocs, rehypeCassiniTables } from "@titan-lang/cassini/markdown";
import { cassiniDarkTheme, cassiniPrintTheme, loadTitanLanguage } from "@titan-lang/cassini/shiki";
import { docsRouteForRepoPath } from "./src/routes.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const sources = JSON.parse(fs.readFileSync(path.join(ROOT, "sources.json"), "utf8"));
// scripts/fetch-sources.mjs records the checkout commit; links to other repository files use it.
const stamp = JSON.parse(fs.readFileSync(path.join(ROOT, ".generated/sources.stamp.json"), "utf8"));
const titanLang = loadTitanLanguage(
  path.join(ROOT, ".generated/sources/vscode-titan/syntaxes/titan.tmLanguage.json"),
);
const repoUrl = `https://github.com/${sources.gpu.repo}`;
const repoLinkRe = new RegExp(
  `^${repoUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/blob/[^/]+/((?:doc/.+|skills/titan-gpu/SKILL|CHANGELOG)\\.md)(#.*)?$`,
  "i",
);

const remarkCassiniDocs = createRemarkCassiniDocs({
  sections: [
    {
      // Staged copies of ../doc, ../skills and ../CHANGELOG.md keep their repository-relative paths.
      matchPath: "/.generated/docs/",
      repoUrl,
      ref: stamp.checkout.sha,
      resolveInternal: docsRouteForRepoPath,
      rewriteExternal(url) {
        const m = url.match(repoLinkRe);
        return m ? docsRouteForRepoPath(m[1], m[2] || "") : null;
      },
    },
  ],
});

export default defineConfig({
  site: "https://gpu.titan-lang.dev",
  trailingSlash: "always",
  markdown: {
    processor: unified({
      remarkPlugins: [remarkCassiniDocs],
      rehypePlugins: [rehypeCassiniTables],
    }),
    shikiConfig: {
      themes: {
        dark: cassiniDarkTheme,
        light: cassiniPrintTheme,
      },
      defaultColor: "dark",
      langs: [titanLang],
    },
  },
});
