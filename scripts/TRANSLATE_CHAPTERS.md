# Bengali chapter translations

The batch translator reads English Markdown chapters and writes Bengali copies into a separate directory without overwriting the English files. It translates chapter titles and prose while preserving structural YAML metadata. It rotates through the configured models when one is busy or unavailable, then rotates through API keys for key-specific errors and quota limits. It saves a per-chapter checkpoint after each translated passage, so you can rerun the command and continue where it stopped.

## Windows PowerShell

Add one or more Gemini API keys and fallback models to the root `.env` file, separated by commas:

```powershell
# In .env:
GEMINI_API_KEYS=YOUR_FIRST_KEY,YOUR_SECOND_KEY,YOUR_THIRD_KEY
GEMINI_MODELS=gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite

# Then run from the project root:
node scripts/translate_chapters.mjs
```

By default, the command translates every `.md` file under `chapters/coi/webnovel` and writes matching files under `chapters_bn/coi/webnovel`. It translates chapter titles and prose, keeps the other YAML metadata intact, and changes the copied master metadata to Bengali. The English source files stay unchanged. Existing translated files are skipped when you rerun the translator.

After translation, run the site generator from the project root and then build the website:

```powershell
python scripts/build_web.py
Set-Location website
npm run build
```

The Bengali reading source will then appear in the Circle of Inevitability source selector.

To choose a different source folder or output location:

```powershell
node scripts/translate_chapters.mjs --input chapters/lotm/webnovel --output chapters_bn/lotm/webnovel
```

To try a specific model only, or provide a custom model fallback list:

```powershell
node scripts/translate_chapters.mjs --model gemini-3.8-flash
node scripts/translate_chapters.mjs --models gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite
```

The `.env` file is ignored by Git and should stay on your computer. Translation requests are sent directly to the Google Gemini API.
