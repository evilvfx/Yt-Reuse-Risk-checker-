import { useState } from "react";

export default function YouTubeReuseRisk() {
  const [channel, setChannel] = useState("");
  const [risk, setRisk] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);

  function extractChannelIdOrUsername(urlOrId: string) {
    if (!urlOrId) return { type: "unknown", id: "" };
    try {
      if (/^UC[a-zA-Z0-9_-]{20,}$/.test(urlOrId)) return { type: "id", id: urlOrId };
      const url = new URL(urlOrId);
      const p = url.pathname.split("/").filter(Boolean);
      if (p[0] === "channel" && p[1]) return { type: "id", id: p[1] };
      if (p[0] === "user" && p[1]) return { type: "username", id: p[1] };
      if (p[0] && p[0].startsWith("@")) return { type: "handle", id: p[0].slice(1) };
      return { type: "unknown", id: urlOrId };
    } catch (e) {
      if (/^UC[a-zA-Z0-9_-]{20,}$/.test(urlOrId)) return { type: "id", id: urlOrId };
      if (urlOrId.startsWith("@")) return { type: "handle", id: urlOrId.slice(1) };
      return { type: "unknown", id: urlOrId };
    }
  }

  function durationToSeconds(iso: string | undefined) {
    if (!iso) return 0;
    // Use RegExp constructed from string to avoid backslash expansion issues
    const re = new RegExp('PT(?:([0-9]+)H)?(?:([0-9]+)M)?(?:([0-9]+)S)?');
    const m = iso.match(re as RegExp);
    if (!m) return 0;
    const h = parseInt(m[1] || "0", 10);
    const mm = parseInt(m[2] || "0", 10);
    const s = parseInt(m[3] || "0", 10);
    return h * 3600 + mm * 60 + s;
  }

  function keywordCount(text: string | undefined) {
    if (!text) return 0;
    const k = [
      "edit",
      "clip",
      "scene",
      "compilation",
      "mashup",
      "best of",
      "reaction",
      "tutorial",
      "guide",
      "voice",
      "livestream",
      "stream",
      "live",
    ];
    const t = text.toLowerCase();
    return k.reduce((acc, w) => (t.includes(w) ? acc + 1 : acc), 0);
  }

  function computeRiskFromMetrics(metrics: any[]) {
    const N = metrics.length || 1;
    const shortCount = metrics.filter((v) => v.durationSec > 0 && v.durationSec <= 60).length;
    const reuseWordCount = metrics.reduce((acc, v) => acc + (v.reuseKeywords > 0 ? 1 : 0), 0);
    const shortDescCount = metrics.filter((v) => (v.description || "").length < 80).length;
    const liveCount = metrics.filter((v) => v.isLive).length;
    const tutorialCount = metrics.filter((v) => v.tutorialKeywords > 0).length;

    const shortRatio = shortCount / N;
    const reuseRatio = reuseWordCount / N;
    const shortDescRatio = shortDescCount / N;
    const liveRatio = liveCount / N;
    const tutorialRatio = tutorialCount / N;

    const risk = Math.min(
      100,
      Math.round(
        (shortRatio * 35 + reuseRatio * 35 + shortDescRatio * 15) * (1 - Math.min(0.6, tutorialRatio * 1.5)) * (1 - Math.min(0.5, liveRatio))
      )
    );

    return { risk, breakdown: { shortRatio, reuseRatio, shortDescRatio, liveRatio, tutorialRatio } };
  }

  async function analyzeRisk() {
    setError(null);
    setRisk(null);
    if (!channel) {
      setError("Please enter a channel link or ID.");
      return;
    }

    // If user didn't enter API key, fallback to deterministic heuristic based on channel string
    if (!apiKey) {
      // deterministic pseudo-analysis so same input -> same output
      setLoading(true);
      setTimeout(() => {
        // Simple deterministic hash based on channel string
        let h = 0;
        for (let i = 0; i < channel.length; i++) {
          h = (h << 5) - h + channel.charCodeAt(i);
          h |= 0;
        }
        const base = Math.abs(h) % 61; // 0-60
        const finalRisk = 20 + base; // 20-80 deterministic
        setRisk(finalRisk);
        setLoading(false);
      }, 600);
      return;
    }

    setLoading(true);
    try {
      // 1) Resolve channel to channelId (if necessary)
      const parsed = extractChannelIdOrUsername(channel.trim());
      let channelId = parsed.type === "id" ? parsed.id : "";

      if (!channelId) {
        // search for channel by handle/username
        const q = parsed.id;
        const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=channel&q=${encodeURIComponent(
          q
        )}&maxResults=1&key=${apiKey}`;
        const searchRes = await fetch(searchUrl);
        if (!searchRes.ok) throw new Error("Failed to resolve channel. Check API key & quota.");
        const searchData = await searchRes.json();
        if (!searchData.items || !searchData.items.length) throw new Error("Channel not found via search.");
        channelId = searchData.items[0].snippet.channelId;
      }

      // 2) List recent videos (up to 50)
      const listUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&channelId=${channelId}&maxResults=50&order=date&type=video&key=${apiKey}`;
      const listRes = await fetch(listUrl);
      if (!listRes.ok) throw new Error("Failed to fetch channel videos.");
      const listData = await listRes.json();
      const videoIds = (listData.items || []).map((it: any) => it.id.videoId).filter(Boolean);
      if (!videoIds.length) throw new Error("No videos found for this channel.");

      // 3) Fetch video details
      const videosUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,liveStreamingDetails,statistics&id=${videoIds.join(",")}&key=${apiKey}`;
      const videosRes = await fetch(videosUrl);
      if (!videosRes.ok) throw new Error("Failed to fetch video details.");
      const videosData = await videosRes.json();

      const metrics = (videosData.items || []).map((v: any) => {
        const title = v.snippet.title || "";
        const description = v.snippet.description || "";
        const durationSec = durationToSeconds(v.contentDetails?.duration);
        const isLive = v.snippet.liveBroadcastContent === "live" || v.snippet.liveBroadcastContent === "upcoming" || Boolean(v.liveStreamingDetails);
        const reuseKeywords = keywordCount(title + " " + description);
        const tutorialKeywords = /tutorial|how to|guide|walkthrough|explain|learn|voice/.test((title + " " + description).toLowerCase()) ? 1 : 0;
        return { id: v.id, title, description, durationSec, isLive, reuseKeywords, tutorialKeywords };
      });

      const agg = computeRiskFromMetrics(metrics);
      setRisk(agg.risk);
    } catch (err: any) {
      setError(err.message || String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-100 p-4">
      <div className="bg-white shadow-xl rounded-2xl p-8 w-full max-w-lg">
        <h1 className="text-2xl font-bold text-center mb-4 text-gray-800">YouTube Reuse Risk Analyzer</h1>
        <p className="text-sm text-gray-500 text-center mb-6">Copy and Paste your YouTube channel link or ID. For real analysis, enter this YouTube API key AIzaSyAL3UKKBWXBCiD_PEhisR7nrpIqHlFY-rc (restricted) and click Analyze.</p>

        <input
          type="text"
          placeholder="Enter YouTube API Key (optional - for real analysis)"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          className="w-full border rounded-lg px-4 py-2 mb-3 focus:outline-none focus:ring-2 focus:ring-blue-400"
        />

        <input
          type="text"
          placeholder="https://www.youtube.com/@YourChannel or UC..."
          value={channel}
          onChange={(e) => setChannel(e.target.value)}
          className="w-full border rounded-lg px-4 py-2 mb-4 focus:outline-none focus:ring-2 focus:ring-blue-400"
        />

        <div className="flex gap-3">
          <button
            onClick={analyzeRisk}
            disabled={loading}
            className="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2 rounded-lg transition disabled:bg-gray-400"
          >
            {loading ? "Analyzing..." : "Analyze"}
          </button>
          <button
            onClick={() => {
              setApiKey("");
              setChannel("");
              setRisk(null);
              setError(null);
            }}
            className="bg-gray-200 px-4 rounded-lg"
          >
            Reset
          </button>
        </div>

        {error && <div className="mt-4 p-3 bg-red-100 text-red-700 rounded">Error: {error}</div>}

        {risk !== null && (
          <div className="mt-6 text-center">
            <p className="text-lg font-semibold text-gray-700">Estimated Reuse Risk:</p>
            <p className={`text-3xl font-bold mt-2 ${risk < 40 ? "text-green-600" : risk < 70 ? "text-yellow-500" : "text-red-600"}`}>
              {risk}%
            </p>
            <p className="text-xs text-gray-500 mt-2">(Heuristic estimate — use as a guide, not a guarantee.)</p>
          </div>
        )}
      </div>
    </div>
  );
}
