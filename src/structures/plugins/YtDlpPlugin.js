const { ExtractorPlugin, Song, Playlist, DisTubeError } = require("distube");
const { spawn, execSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const https = require("https");

const isWindows = process.platform === "win32";
const defaultFilename = `yt-dlp${isWindows ? ".exe" : ""}`;

function findBinary() {
	if (process.env.YTDLP_PATH && fs.existsSync(process.env.YTDLP_PATH)) {
		return process.env.YTDLP_PATH;
	}

	const candidates = [
		path.join(process.cwd(), "node_modules", "@distube", "yt-dlp", "bin", defaultFilename),
		path.join(process.cwd(), "bin", defaultFilename),
		path.join(__dirname, "..", "..", "..", "bin", defaultFilename),
		path.join(__dirname, "..", "..", "..", "node_modules", "@distube", "yt-dlp", "bin", defaultFilename)
	];

	for (const candidate of candidates) {
		if (fs.existsSync(candidate)) {
			return candidate;
		}
	}

	// Try system PATH
	try {
		const cmd = isWindows ? `where ${defaultFilename}` : `which yt-dlp`;
		const res = execSync(cmd, { stdio: ["pipe", "pipe", "ignore"], encoding: "utf8" }).trim();
		const firstLine = res.split(/\r?\n/)[0];
		if (firstLine && fs.existsSync(firstLine)) {
			return firstLine;
		}
	} catch {
		// Not in PATH
	}

	return candidates[0];
}

async function downloadBinary(targetPath) {
	const dir = path.dirname(targetPath);
	if (!fs.existsSync(dir)) {
		fs.mkdirSync(dir, { recursive: true });
	}

	const downloadUrl = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${defaultFilename}`;
	console.log(`[YtDlpPlugin] Downloading latest yt-dlp binary from ${downloadUrl}...`);

	return new Promise((resolve, reject) => {
		const fetchWithRedirects = (url, redirects = 0) => {
			if (redirects > 5) return reject(new Error("Too many redirects"));

			https.get(url, { headers: { "User-Agent": "mrdia-bot" } }, (res) => {
				if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
					return fetchWithRedirects(res.headers.location, redirects + 1);
				}
				if (res.statusCode !== 200) {
					return reject(new Error(`Failed to download yt-dlp: HTTP ${res.statusCode}`));
				}

				const fileStream = fs.createWriteStream(targetPath, { mode: 0o755 });
				res.pipe(fileStream);
				fileStream.on("finish", () => {
					fileStream.close(() => {
						try {
							fs.chmodSync(targetPath, 0o755);
						} catch {}
						console.log(`[YtDlpPlugin] Downloaded yt-dlp to ${targetPath}`);
						resolve(targetPath);
					});
				});
				fileStream.on("error", reject);
			}).on("error", reject);
		};

		fetchWithRedirects(downloadUrl);
	});
}

function runYtDlp(binaryPath, args, options = {}) {
	return new Promise((resolve, reject) => {
		const proc = spawn(binaryPath, args, options);
		let stdout = "";
		let stderr = "";

		proc.stdout?.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
		});

		proc.stderr?.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});

		proc.on("error", (err) => {
			reject(new Error(`Failed to execute yt-dlp: ${err.message}`));
		});

		proc.on("close", (code) => {
			if (code !== 0) {
				const errorMsg = stderr.trim() || stdout.trim() || `yt-dlp exited with code ${code}`;
				return reject(new Error(errorMsg));
			}

			// Clean stdout to extract valid JSON
			const trimmed = stdout.trim();
			// Find first '{' or '[' to ignore any leading stdout warnings/notices
			const jsonStartObj = trimmed.indexOf("{");
			const jsonStartArr = trimmed.indexOf("[");
			let startIdx = 0;
			if (jsonStartObj !== -1 && jsonStartArr !== -1) {
				startIdx = Math.min(jsonStartObj, jsonStartArr);
			} else if (jsonStartObj !== -1) {
				startIdx = jsonStartObj;
			} else if (jsonStartArr !== -1) {
				startIdx = jsonStartArr;
			}

			const jsonStr = trimmed.slice(startIdx);
			try {
				const parsed = JSON.parse(jsonStr);
				resolve(parsed);
			} catch (parseErr) {
				reject(new Error(`Failed to parse yt-dlp JSON output: ${parseErr.message}\nOutput preview: ${jsonStr.slice(0, 200)}`));
			}
		});
	});
}

function normalizeQuery(input) {
	if (typeof input !== "string") return input;
	let query = input.trim();
	if (!/^https?:\/\//i.test(query)) return query;

	try {
		const parsed = new URL(query);
		const host = parsed.hostname.toLowerCase();

		if (host.includes("youtube.com") || host.includes("youtu.be")) {
			// Normalize music.youtube.com to www.youtube.com for reliable extraction
			if (host === "music.youtube.com") {
				parsed.hostname = "www.youtube.com";
			}

			// Handle youtu.be shortlinks
			if (host === "youtu.be") {
				const videoId = parsed.pathname.slice(1);
				if (videoId) {
					parsed.hostname = "www.youtube.com";
					parsed.pathname = "/watch";
					parsed.searchParams.set("v", videoId);
				}
			}

			// For /watch endpoints, strip auto-generated radio/mix playlists (RD... or UL...)
			if (parsed.pathname === "/watch") {
				const listId = parsed.searchParams.get("list");
				if (listId && (listId.startsWith("RD") || listId.startsWith("UL"))) {
					parsed.searchParams.delete("list");
					parsed.searchParams.delete("index");
					parsed.searchParams.delete("start_radio");
				}
			}

			// Clean tracking and UI parameters
			parsed.searchParams.delete("si");
			parsed.searchParams.delete("feature");
			parsed.searchParams.delete("pp");

			return parsed.toString();
		}
	} catch {}

	return query;
}

function formatYtDlpError(rawMsg) {
	if (!rawMsg || typeof rawMsg !== "string") return "Failed to retrieve song info.";
	const msg = rawMsg.toLowerCase();
	if (msg.includes("private video")) {
		return "This video is private and cannot be played.";
	}
	if (msg.includes("requested format is not available")) {
		return "No playable audio format was found for this video.";
	}
	if (msg.includes("video unavailable") || msg.includes("this video has been removed") || msg.includes("not available")) {
		return "This video is unavailable or has been removed.";
	}
	if (msg.includes("confirm your age") || msg.includes("age-restricted")) {
		return "This video is age-restricted and requires authentication.";
	}
	if (msg.includes("members-only")) {
		return "This video is only available to channel members.";
	}
	const firstLine = rawMsg.split(/\r?\n/)[0].replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/i, "").trim();
	return firstLine || rawMsg;
}

function createYtDlpSongClass(BaseSong) {
	return class YtDlpSong extends BaseSong {
		constructor(plugin, info, options = {}) {
			const songUrl =
				info.webpage_url ||
				info.original_url ||
				info.url ||
				(info.id ? `https://www.youtube.com/watch?v=${info.id}` : undefined);

			super(
				{
					plugin,
					source: info.extractor || "youtube",
					playFromSource: true,
					id: info.id,
					name: info.title || info.fulltitle || "Unknown Title",
					url: normalizeQuery(songUrl),
					isLive: Boolean(info.is_live),
					thumbnail: info.thumbnail || (info.thumbnails && info.thumbnails[0] ? info.thumbnails[0].url : undefined),
					duration: info.is_live ? 0 : (info.duration || 0),
					uploader: {
						name: info.uploader || info.channel || info.artist || "Unknown Artist",
						url: info.uploader_url || info.channel_url
					},
					views: info.view_count || 0,
					likes: info.like_count || 0,
					dislikes: info.dislike_count || 0,
					reposts: info.repost_count || 0,
					ageRestricted: Boolean(info.age_limit && info.age_limit >= 18)
				},
				options
			);
		}
	};
}

const YtDlpSong = createYtDlpSongClass(Song);

class CustomYtDlpPlugin extends ExtractorPlugin {
	constructor(options = {}) {
		super();
		this.options = { autoUpdate: true, ...options };
		this.SongClass = options.Song ? createYtDlpSongClass(options.Song) : YtDlpSong;
		this.PlaylistClass = options.Playlist || Playlist;
		this.binaryPath = options.binaryPath || findBinary();
		this._updatePromise = null;
		this._lastUpdateCheck = 0;

		if (!fs.existsSync(this.binaryPath)) {
			downloadBinary(this.binaryPath)
				.then(() => {
					if (this.options.autoUpdate) this.checkUpdate();
				})
				.catch((err) => {
					console.error("[YtDlpPlugin] Binary auto-download failed:", err);
				});
		} else if (this.options.autoUpdate) {
			this.checkUpdate();
			// Check for updates every 24 hours
			this.updateInterval = setInterval(() => this.checkUpdate(), 24 * 60 * 60 * 1000);
			if (this.updateInterval.unref) this.updateInterval.unref();
		}
	}

	async checkUpdate() {
		if (this._updatePromise) {
			return this._updatePromise;
		}

		this._lastUpdateCheck = Date.now();
		this._updatePromise = new Promise((resolve) => {
			try {
				let updated = false;
				const proc = spawn(this.binaryPath, ["-U"]);
				proc.stdout?.on("data", (data) => {
					const str = data.toString().trim();
					if (str.includes("Updating") || str.includes("Updated")) {
						updated = true;
						console.log(`[YtDlpPlugin] ${str}`);
					}
				});
				proc.stderr?.on("data", (data) => {
					const str = data.toString().trim();
					if (str) {
						console.warn(`[YtDlpPlugin] Update notice: ${str}`);
					}
				});
				proc.on("error", (err) => {
					console.warn(`[YtDlpPlugin] Background update check notice:`, err.message);
					resolve(false);
				});
				proc.on("close", () => {
					resolve(updated);
				});
			} catch (err) {
				console.warn(`[YtDlpPlugin] Background update check notice:`, err.message);
				resolve(false);
			}
		}).finally(() => {
			this._updatePromise = null;
		});

		return this._updatePromise;
	}

	async runWithAutoUpdate(flags) {
		try {
			return await runYtDlp(this.binaryPath, flags);
		} catch (err) {
			const msg = (err.message || "").toLowerCase();
			const isNonUpdateable =
				msg.includes("private video") ||
				msg.includes("confirm your age") ||
				msg.includes("age-restricted") ||
				msg.includes("members-only");

			const cooldownMs = 5 * 60 * 1000;
			const canCheckUpdate =
				this.options.autoUpdate &&
				!isNonUpdateable &&
				(this._updatePromise || Date.now() - this._lastUpdateCheck >= cooldownMs);

			if (canCheckUpdate) {
				console.warn(`[YtDlpPlugin] yt-dlp failed, checking for update before retrying...`);
				const updated = await this.checkUpdate();
				if (updated) {
					try {
						return await runYtDlp(this.binaryPath, flags);
					} catch (retryErr) {
						const cleanMsg = formatYtDlpError(retryErr.message);
						throw new DisTubeError("YTDLP_ERROR", cleanMsg);
					}
				}
			}

			const cleanMsg = formatYtDlpError(err.message);
			throw new DisTubeError("YTDLP_ERROR", cleanMsg);
		}
	}

	init(distube) {
		super.init(distube);
		if (distube?.constructor?.Playlist && !this.options.Playlist) {
			this.PlaylistClass = distube.constructor.Playlist;
		}
		if (distube?.constructor?.Song && !this.options.Song) {
			this.SongClass = createYtDlpSongClass(distube.constructor.Song);
		}
		if (this.distube.plugins[this.distube.plugins.length - 1] !== this) {
			console.warn(`[${this.constructor.name}] This plugin is recommended to be the last plugin in DisTube.`);
		}
	}

	validate() {
		return true;
	}

	async searchSong(query, options = {}) {
		return this.resolve(query, options);
	}

	async resolve(input, options = {}) {
		let query = typeof input === "string" ? input.trim() : "";
		query = normalizeQuery(query);
		const isUrl = /^https?:\/\//i.test(query);
		if (!isUrl) {
			query = `ytsearch1:${query}`;
		}

		const isPlaylistUrl = /[?&]list=([a-zA-Z0-9_-]+)/i.test(query);
		const flags = [
			query,
			"--dump-single-json",
			"--no-warnings",
			"--prefer-free-formats",
			"--skip-download",
			"--simulate",
			isPlaylistUrl ? "--flat-playlist" : "--no-playlist"
		];

		if (this.options.cookies) {
			flags.push("--cookies", this.options.cookies);
		}

		const info = await this.runWithAutoUpdate(flags);

		if (info._type === "playlist" || Array.isArray(info.entries)) {
			let entries = (info.entries || []).filter(
				(entry) =>
					entry &&
					(entry.url || entry.id) &&
					entry.title !== "[Private video]" &&
					entry.title !== "[Deleted video]"
			);
			if (entries.length === 0) {
				throw new DisTubeError("YTDLP_ERROR", "The playlist is empty or contains no playable videos.");
			}

			// If it was a search (ytsearch1), return single song directly
			if (query.startsWith("ytsearch1:") && entries.length > 0) {
				return new this.SongClass(this, entries[0], options);
			}

			return new this.PlaylistClass(
				{
					source: info.extractor || "youtube",
					songs: entries.map((entry) => new this.SongClass(this, entry, options)),
					id: info.id ? info.id.toString() : "",
					name: info.title || "Playlist",
					url: info.webpage_url || (isUrl ? query : undefined),
					thumbnail: info.thumbnails?.[0]?.url || info.thumbnail
				},
				options
			);
		}

		return new this.SongClass(this, info, options);
	}

	async getStreamURL(song) {
		if (!song.url) {
			throw new DisTubeError("YTDLP_INVALID_SONG", "Cannot get stream URL from invalid song.");
		}

		const streamTarget = normalizeQuery(song.url);
		const flags = [
			streamTarget,
			"--dump-single-json",
			"--no-warnings",
			"--prefer-free-formats",
			"--skip-download",
			"--simulate",
			"--no-playlist",
			"-f",
			"ba/ba*/b"
		];

		if (this.options.cookies) {
			flags.push("--cookies", this.options.cookies);
		}

		const info = await this.runWithAutoUpdate(flags);

		if (Array.isArray(info.entries)) {
			if (!info.entries[0]?.url) {
				throw new DisTubeError("YTDLP_ERROR", "Cannot get stream URL for playlist entry.");
			}
			return info.entries[0].url;
		}

		if (!info.url) {
			throw new DisTubeError("YTDLP_ERROR", "No stream URL found in yt-dlp output.");
		}

		return info.url;
	}

	getRelatedSongs() {
		return [];
	}
}

module.exports = {
	CustomYtDlpPlugin,
	YtDlpPlugin: CustomYtDlpPlugin,
	YtDlpSong,
	runYtDlp,
	normalizeQuery
};
