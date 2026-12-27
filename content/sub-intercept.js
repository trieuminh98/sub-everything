// Sub Everything — Universal Subtitle Network Interceptor (MAIN world, zero extra permissions)
// Passively clones subtitle responses (YouTube /api/timedtext, WebVTT, SRT, TTML/DFXP)
// so Sub Everything can auto-merge sentences and pre-translate 45s ahead with 0ms playback lag.

(() => {
  if (window.__subEverythingInterceptLoaded) return;
  window.__subEverythingInterceptLoaded = true;

  const SUB_URL_RE = /(?:\/api\/timedtext\b|\.(?:vtt|srt|ttml|dfxp)(?:[?#]|$)|nflxvideo\.net\/\?o=|\/bfs\/subtitle\/)/i;
  const NON_SUB_URL_RE = /(?:thumb(?:nail)?s?[-_]?sprites?|storyboard|preview[-_]?sprites?|chapters?)\.(?:vtt|srt)(?:[?#]|$)/i;
  const SUB_CT_RE = /(?:text\/vtt|application\/ttml|application\/x-subrip)/i;

  function isSubUrl(url) {
    return typeof url === "string" && SUB_URL_RE.test(url) && !NON_SUB_URL_RE.test(url);
  }

  function isSubResponse(url, contentType) {
    if (typeof url === "string" && NON_SUB_URL_RE.test(url)) return false;
    if (isSubUrl(url)) return true;
    return typeof contentType === "string" && SUB_CT_RE.test(contentType);
  }

  function emitSubtitle(url, contentType, body) {
    if (!body || typeof body !== "string" || body.length < 12) return;
    try {
      window.dispatchEvent(new CustomEvent("__sub_everything_net_sub__", {
        detail: { url: String(url || ""), contentType: String(contentType || ""), body },
      }));
    } catch { /* ignore */ }
  }

  // 1. Hook window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (...args) {
      const req = args[0];
      const url = typeof req === "string" ? req : (req && typeof req.url === "string" ? req.url : "");
      const promise = origFetch.apply(this, args);
      promise.then((res) => {
        try {
          if (!res || !res.ok) return;
          const finalUrl = res.url || url;
          const ct = res.headers?.get?.("content-type") || "";
          if (!isSubResponse(finalUrl, ct)) return;
          res.clone().text().then((body) => emitSubtitle(finalUrl, ct, body)).catch(() => {});
        } catch { /* ignore */ }
      }).catch(() => {});
      return promise;
    };
  }

  // 2. Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__seSubUrl = typeof url === "string" ? url : String(url || "");
    return origOpen.apply(this, [method, url, ...rest]);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    try {
      this.addEventListener("load", function () {
        try {
          const finalUrl = this.responseURL || this.__seSubUrl || "";
          const ct = this.getResponseHeader?.("content-type") || "";
          if (!isSubResponse(finalUrl, ct)) return;
          if (this.responseType === "" || this.responseType === "text") {
            emitSubtitle(finalUrl, ct, this.responseText);
          }
        } catch { /* ignore */ }
      });
    } catch { /* ignore */ }
    return origSend.apply(this, args);
  };

  // 3. Synchronous YouTube caption-track probe for isolated content script (detects no-CC videos for Whisper)
  window.addEventListener("__sub_everything_yt_probe_req__", () => {
    try {
      const mp = document.getElementById("movie_player");
      const pr = mp?.getPlayerResponse?.() || window.ytInitialPlayerResponse;
      const videoId = pr?.videoDetails?.videoId || "";
      const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      const hasTracks = pr ? (Array.isArray(tracks) && tracks.length > 0) : null;
      window.dispatchEvent(new CustomEvent("__sub_everything_yt_probe_res__", {
        detail: { videoId, hasTracks },
      }));
    } catch { /* ignore */ }
  });
})();
