<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "@iconify/svelte";

  let { chapterId, getSource, onViewChange } = $props<{
    chapterId: string;
    getSource: () => string;
    onViewChange: (showTranslation: boolean) => void;
  }>();

  const KEY_STORAGE = "lotm-gemini-keys";
  const CACHE_PREFIX = "lotm-bengali-translation:";
  const LAST_KEY_INDEX = "lotm-gemini-last-key";
  const LAST_MODEL_INDEX = "lotm-gemini-last-model";
  const MODELS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
  const MAX_CHUNK_CHARS = 6000;

  let keys = $state<string[]>([]);
  let draftKeys = $state<string[]>([]);
  let showKeyDialog = $state(false);
  let showTranslation = $state(false);
  let translatedText = $state("");
  let isTranslating = $state(false);
  let statusMessage = $state("");
  let errorMessage = $state("");
  let sourceText = "";

  onMount(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY_STORAGE) || "[]");
      if (Array.isArray(saved)) keys = saved.filter((key) => typeof key === "string");
    } catch {
      keys = [];
    }
    loadCachedTranslation();
  });

  $effect(() => {
    chapterId;
    showTranslation = false;
    sourceText = "";
    onViewChange(false);
    errorMessage = "";
    statusMessage = "";
    loadCachedTranslation();
  });

  function loadCachedTranslation() {
    if (typeof localStorage === "undefined") return;
    try {
      translatedText = localStorage.getItem(CACHE_PREFIX + chapterId) || "";
    } catch {
      translatedText = "";
    }
  }

  function openKeyDialog() {
    draftKeys = keys.length ? [...keys] : [""];
    showKeyDialog = true;
  }

  function toggleTranslation() {
    showTranslation = !showTranslation;
    onViewChange(showTranslation);
  }

  function saveKeys() {
    keys = draftKeys.map((key) => key.trim()).filter(Boolean);
    localStorage.setItem(KEY_STORAGE, JSON.stringify(keys));
    showKeyDialog = false;
    errorMessage = "";
    statusMessage = keys.length ? `${keys.length} API key${keys.length === 1 ? "" : "s"} saved in this browser.` : "API keys removed.";
  }

  function splitIntoChunks(text: string): string[] {
    const chunks: string[] = [];
    let remaining = text.trim();
    while (remaining.length > MAX_CHUNK_CHARS) {
      let splitAt = remaining.lastIndexOf("\n\n", MAX_CHUNK_CHARS);
      if (splitAt < MAX_CHUNK_CHARS * 0.55) splitAt = remaining.lastIndexOf(" ", MAX_CHUNK_CHARS);
      if (splitAt < MAX_CHUNK_CHARS * 0.55) splitAt = MAX_CHUNK_CHARS;
      chunks.push(remaining.slice(0, splitAt).trim());
      remaining = remaining.slice(splitAt).trim();
    }
    if (remaining) chunks.push(remaining);
    return chunks;
  }

  async function translateChunk(
    chunk: string,
    startKeyIndex: number,
    startModelIndex: number,
  ): Promise<{ text: string; keyIndex: number; modelIndex: number }> {
    let lastError = "Gemini could not translate this chapter.";
    for (let modelOffset = 0; modelOffset < MODELS.length; modelOffset += 1) {
      const modelIndex = (startModelIndex + modelOffset) % MODELS.length;
      const model = MODELS[modelIndex];
      let switchModel = false;
      for (let keyOffset = 0; keyOffset < keys.length; keyOffset += 1) {
        const keyIndex = (startKeyIndex + keyOffset) % keys.length;
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": keys[keyIndex],
            },
            body: JSON.stringify({
              systemInstruction: {
                parts: [{
                  text: "You are an expert literary translator. Translate the supplied English web-novel passage into fluent, natural Bengali written in Bengali script. Preserve meaning, tone, paragraph breaks, dialogue, names, and any inline markers. Keep established fictional names and terms consistent. Return only the Bengali translation, with no preface or notes.",
                }],
              },
              contents: [{ role: "user", parts: [{ text: chunk }] }],
              generationConfig: { temperature: 0.25 },
            }),
          },
        );

        if (response.ok) {
          const data = await response.json();
          const result = data.candidates?.[0]?.content?.parts
            ?.map((part: { text?: string }) => part.text || "")
            .join("")
            .trim();
          if (!result) throw new Error(`Gemini model ${model} returned an empty translation. Please try again.`);
          if (modelOffset > 0) statusMessage = `Fallback model ${model} is translating this chapter.`;
          return { text: result, keyIndex, modelIndex };
        }

        let detail = "";
        try {
          const data = await response.json();
          detail = data.error?.message || "";
        } catch {
          // Keep the readable fallback below when the response is not JSON.
        }
        lastError = detail || `Gemini returned HTTP ${response.status} for ${model}.`;
        const invalidKey = /API_KEY_INVALID|API key (is )?not valid|key expired/i.test(detail);
        const modelUnavailable = response.status === 404
          || response.status >= 500
          || /high demand|overloaded|model.{0,30}(unavailable|not found|not supported)|temporarily unavailable/i.test(detail);
        if (modelUnavailable) {
          switchModel = true;
          break;
        }
        if ([401, 403, 429].includes(response.status) || invalidKey) continue;
        throw new Error(lastError);
      }
      if (switchModel && modelOffset + 1 < MODELS.length) {
        statusMessage = `${model} is unavailable or busy. Trying another Gemini model…`;
      }
    }
    throw new Error(`${lastError} All configured Gemini models and saved API keys have been tried.`);
  }

  async function translateChapter() {
    errorMessage = "";
    statusMessage = "";
    if (!keys.length) {
      errorMessage = "Add a Gemini API key to start translating.";
      openKeyDialog();
      return;
    }

    if (!sourceText) sourceText = getSource().trim();
    const source = sourceText;
    if (!source) {
      errorMessage = "This chapter has no readable text to translate.";
      return;
    }

    isTranslating = true;
    try {
      const chunks = splitIntoChunks(source);
      const results: string[] = [];
      let keyIndex = Number(localStorage.getItem(LAST_KEY_INDEX) || 0) % keys.length;
      let modelIndex = Number(localStorage.getItem(LAST_MODEL_INDEX) || 0) % MODELS.length;
      for (let index = 0; index < chunks.length; index += 1) {
        statusMessage = `বাংলায় অনুবাদ হচ্ছে… ${index + 1}/${chunks.length}`;
        const result = await translateChunk(chunks[index], keyIndex, modelIndex);
        results.push(result.text);
        keyIndex = result.keyIndex;
        modelIndex = result.modelIndex;
        localStorage.setItem(LAST_KEY_INDEX, String(keyIndex));
        localStorage.setItem(LAST_MODEL_INDEX, String(modelIndex));
      }
      translatedText = results.join("\n\n");
      try {
        localStorage.setItem(CACHE_PREFIX + chapterId, translatedText);
      } catch {
        statusMessage = "Translation complete. Browser storage is full, so it was not cached.";
      }
      showTranslation = true;
      onViewChange(true);
      if (!statusMessage.startsWith("Translation complete.")) {
        statusMessage = "বাংলা অনুবাদ প্রস্তুত। এই অধ্যায়ের অনুবাদ এই ব্রাউজারে সংরক্ষিত হয়েছে।";
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "Translation failed. Please try again.";
    } finally {
      isTranslating = false;
    }
  }
</script>

<section class="mb-5 rounded-box border border-base-content/10 bg-base-200/70 p-3 sm:p-4" aria-label="Bengali chapter translation">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex items-center gap-2 text-sm">
      <Icon icon="material-symbols:translate-rounded" class="size-5 text-primary" />
      <span class="font-semibold">English → বাংলা</span>
      {#if translatedText}
        <span class="badge badge-sm badge-success">Cached</span>
      {/if}
    </div>
    <div class="flex gap-2">
      <button class="btn btn-sm btn-ghost" onclick={openKeyDialog} disabled={isTranslating}>
        <Icon icon="material-symbols:key-rounded" class="size-4" />
        API keys ({keys.length})
      </button>
      {#if translatedText}
        <button class="btn btn-sm btn-outline btn-primary" onclick={toggleTranslation} disabled={isTranslating}>
          {showTranslation ? "Show English" : "Show Bengali"}
        </button>
      {/if}
      <button class="btn btn-sm btn-primary" onclick={translateChapter} disabled={isTranslating}>
        {#if isTranslating}
          <span class="loading loading-spinner loading-xs"></span>
          Translating
        {:else if translatedText}
          Translate again
        {:else}
          Translate to Bengali
        {/if}
      </button>
    </div>
  </div>
  {#if statusMessage}<p class="mt-2 text-xs opacity-70" aria-live="polite">{statusMessage}</p>{/if}
  {#if errorMessage}<p class="mt-2 text-sm text-error" role="alert">{errorMessage}</p>{/if}
</section>

<dialog class="modal" open={showKeyDialog}>
  <div class="modal-box max-w-lg">
    <div class="mb-4 flex items-center justify-between">
      <h2 class="text-lg font-bold">Gemini API keys</h2>
      <button class="btn btn-sm btn-circle btn-ghost" aria-label="Close" onclick={() => (showKeyDialog = false)}>✕</button>
    </div>
    <p class="mb-4 text-sm opacity-75">Add more than one key. The translator can switch models when one is busy and try another saved key when a key is limited. Keys are stored only in this browser and sent directly to Google Gemini.</p>
    <div class="space-y-3">
      {#each draftKeys as key, index}
        <div class="join w-full">
          <input class="input input-bordered join-item w-full" type="password" autocomplete="off" placeholder="Gemini API key {index + 1}" bind:value={draftKeys[index]} />
          <button class="btn join-item" aria-label="Remove key {index + 1}" onclick={() => (draftKeys = draftKeys.filter((_, i) => i !== index))} disabled={draftKeys.length === 1}>Remove</button>
        </div>
      {/each}
    </div>
    <div class="modal-action justify-between">
      <button class="btn btn-ghost" onclick={() => (draftKeys = [...draftKeys, ""])}>Add another key</button>
      <div class="flex gap-2">
        <button class="btn" onclick={() => (showKeyDialog = false)}>Cancel</button>
        <button class="btn btn-primary" onclick={saveKeys}>Save keys</button>
      </div>
    </div>
  </div>
  <button class="modal-backdrop" aria-label="Close API key settings" onclick={() => (showKeyDialog = false)}></button>
</dialog>

{#if showTranslation && translatedText}
  <div class="chapter-content prose prose-lg md:prose-xl max-w-none wrap-break-word mb-8" lang="bn" aria-live="polite">
    {#each translatedText.split(/\n{2,}/) as paragraph}
      <p>{paragraph}</p>
    {/each}
  </div>
{/if}
