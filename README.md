# ReadFirst

A Chrome extension that tells you whether the open article is worth reading. It replies with **read / skim / skip**, a category, key points and the reason, using either **free Gemini** or a **local Ollama model**.

## 1. Install the extension

1. Unzip the file somewhere permanent, such as `Documents\readfirst`.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the `readfirst` folder (the one with `manifest.json` in it).
4. Pin ReadFirst from the puzzle-piece menu. The settings page opens by itself the first time.

## 2. Set up Ollama (Windows)

You need Windows 10 22H2 or later, or Windows 11.

1. Install Ollama from <https://ollama.com>.
2. In Command Prompt, run:
   ```
   ollama pull llama3.2:3b
   setx OLLAMA_ORIGINS "chrome-extension://*"
   ```
   The second line lets Chrome extensions talk to Ollama.
3. Right-click the Ollama icon near the clock, choose **Quit Ollama**, then start it again from the Start menu. The setting only works after this restart.
4. In ReadFirst **Settings**, click **Test** under Ollama. The first test loads the model and can take a few minutes.

On a Mac, use `launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"` in place of `setx`, then restart Ollama.

## 3. Set up free Gemini

1. Sign in to <https://aistudio.google.com/apikey> with your **personal** account and create a key. A Gemini key that already works in TabShelf is fine too.
2. Paste it into ReadFirst **Settings** and click **Test**.

**Free tier unavailable?** Google does not offer it to every project. First test your existing TabShelf key. If that fails too, complete age verification on your Google account and try again. If it still fails, run `ollama pull qwen3:4b` and tick **Ollama spare** in the benchmark, which still gives you two models.

## 4. Use it

1. On an article, click the ReadFirst icon. The side panel opens.
2. Pick a model and click **Check this page**. The JSON streams in, then the verdict appears.
3. After moving to another tab, click the icon again on that tab. To avoid this, click **Allow on all sites** when it is offered.

## 5. Run the benchmark

1. Open **Benchmark** from the side panel. Set **Number of tasks** to 3 for a quick trial.
2. Plug the laptop in, set it back to 20 and click **Run benchmark**. Expect about 20-30 minutes for `llama3.2:3b` on an older CPU. Keep the tab open.
3. If it stops, for example at a rate limit, click **Resume**. Finished tasks are kept.
4. Download `RESULTS.md`, which holds the summary table and every task.

**Success** means valid JSON with an accepted category *and* verdict. Latency includes the retry but not model loading or rate-limit waits.

To see retries in action, untick **Let the provider enforce the JSON schema** and run it again.

## How it works

| Step | File |
|---|---|
| Streaming from Gemini (server-sent events) and Ollama (JSON lines) | `lib/providers.js` |
| JSON schema, validator, prompts | `lib/schema.js` |
| Validate every reply, retry once with the exact errors | `lib/engine.js` |
| 20 baseline tasks | `tasks.json` |
| Scoring, results table, prices | `lib/stats.js`, `lib/settings.js` |

A failed reply is sent back once with messages such as `$.keyPoints: expected at most 3 items, got 4`. If the second reply also fails, ReadFirst shows the error and never displays unchecked data.

## Privacy

- Your API key stays in this Chrome profile. It is not in any download.
- With Ollama, page text stays on your computer.
- With Gemini, up to 1,500 characters of the page plus its title and site name go to Google when you click **Check this page**. Google may use free-tier data to improve its products, so use Ollama for private pages.

## Common problems

| Message | Fix |
|---|---|
| Could not reach Ollama / Ollama refused the extension | Start Ollama. If it is running, redo steps 2 and 3 of the Ollama setup |
| Ollama does not have this model | Run the `ollama pull` command shown in the message |
| Gemini rate limit reached | Raise the pause in Settings, or click Resume later |
| ReadFirst has no access to this tab yet | Click the toolbar icon while on that page |
