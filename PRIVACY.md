# Privacy Policy — Sub Everything

*Last updated: December 27, 2026*

**Sub Everything** is designed to run **100% locally on your device**.

## Data Collection & Transmission

- **We do not collect, store, sell, or transmit any personal data, browsing history, video titles, subtitles, or audio recordings to any external server.**
- All subtitle translation (**Chrome Built-in Translator**, **Gemini Nano**, and optional **Hunyuan-MT 1.8B WebGPU/WASM**) and optional **Whisper speech-to-text** run entirely inside your browser.
- When you explicitly choose to download an optional open-source model (**Hunyuan-MT 1.8B** or **Whisper**), your browser fetches the model weights directly from Hugging Face (`huggingface.co`) and caches them locally in your browser storage. No user data or page content is sent in these requests.
- **Optional Feedback & Uninstall Survey:** If you click **Feedback** in the popup or uninstall the extension, Chrome opens an optional Google Form pre-filled only with non-personal extension metadata (extension version, browser version, selected engine/language pair, and current site domain when reporting a broken site). Submitting the form is strictly voluntary.

## Local Storage

Sub Everything uses `chrome.storage.local` solely on your device to save:
- Your language pair, subtitle display style, font size, and overlay position
- Websites you explicitly add to your "Auto-enable" or "Hide icon" lists
- Subtitle lines you explicitly save using the "Save" button

You can clear saved notes or remove any site from your lists at any time in **Settings** (`options/options.html`), or uninstall the extension to remove all stored data.

## Permissions Used

- **`storage`**: Persist your preferences and saved notes locally.
- **`activeTab`**: Inspect whether the active tab has a video when you open the popup or press `Alt+S`.
- **`tabCapture`**: Tap audio from the active video tab only when you explicitly start local Whisper speech-to-text on a video without captions. Audio is processed locally in memory and never uploaded.
- **`offscreen`**: Host the local WebGPU/WASM AI runtime inside an MV3 offscreen document.
- **Content script (`<all_urls>`)**: Detect visible HTML5 `<video>` elements on websites so bilingual subtitles work across learning and video platforms. On pages without a visible video, no UI is injected and no page content is read.

## Contact

For questions or privacy requests, please open an issue on the project's GitHub repository.
