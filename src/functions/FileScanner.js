const fs = require("fs");
const path = require("path");

/**
 * Recursively scan a directory and return an array of absolute file paths.
 * @param {string} dir - Directory path to scan.
 * @returns {Promise<string[]>}
 */
async function FileScanner(dir) {
	const results = [];
	let entries;
	try {
		entries = await fs.promises.readdir(dir, { withFileTypes: true });
	} catch (err) {
		if (err && err.code === "ENOENT") return results;
		throw err;
	}

	for (const entry of entries) {
		const fullPath = path.resolve(dir, entry.name);
		if (entry.isDirectory()) {
			const nested = await FileScanner(fullPath);
			results.push(...nested);
		} else if (entry.isFile()) {
			results.push(fullPath);
		}
	}

	return results;
}

module.exports = FileScanner;
