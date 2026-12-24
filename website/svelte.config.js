import adapter from "@sveltejs/adapter-static";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { readFileSync } from "node:fs";

const base = process.env.BASE_PATH || "";
const books = JSON.parse(
  readFileSync(new URL("./src/lib/meta.json", import.meta.url), "utf8"),
);
const chapterEntries = Object.entries(books).flatMap(([book, translations]) =>
  Object.entries(translations).flatMap(([translation, chapters]) =>
    chapters.map((chapter) => `/read/${book}/${translation}/${chapter.slug}`),
  ),
);

/** @type {import('@sveltejs/kit').Config} */
const config = {
  extensions: [".svelte"],
  preprocess: [
    vitePreprocess(),
  ],
  kit: {
    paths: { base },
    adapter: adapter({
      pages: "build",
      assets: "build",
      fallback: "404.html",
      precompress: false,
      strict: true,
    }),

    prerender: {
      concurrency: 5,
      crawl: true,
      entries: ["*", ...chapterEntries],
      handleHttpError: "warn",
      handleUnseenRoutes: "ignore",
    },

    alias: {
      $lib: "./src/lib",
    },
  },
};

export default config;
