# Host the reader on GitHub Pages

The repository includes a GitHub Actions workflow at `.github/workflows/deploy-pages.yml`. It generates chapter routes, copies illustrations into the static site, builds the SvelteKit site, and deploys the `website/build` output.

## Enable deployment

1. Push this project to a GitHub repository.
2. In the repository, open **Settings → Pages** and set the build and deployment source to **GitHub Actions**.
3. Push to the repository. The workflow publishes on each push; you can also start it from the **Actions** tab with **Run workflow**.

The workflow sets SvelteKit's base path from the repository name, so a project site served from `https://OWNER.github.io/REPOSITORY/` can load its pages, images, and navigation correctly. For an `OWNER.github.io` repository, it uses the domain root.

## Bengali translations

The Pages workflow includes Bengali chapters when `chapters_bn/lotm/webnovel` or `chapters_bn/coi/webnovel` is present in the repository. Use the Gemini translator described in [scripts/TRANSLATE_CHAPTERS.md](scripts/TRANSLATE_CHAPTERS.md), then commit the generated Bengali chapter files so Actions can include them in the site.

Keep `.env` local. It is ignored by Git and is not needed to build or deploy the static site. Readers who use the on-demand translator enter their own Gemini keys in the browser.
