import {
	migrateSharedSaves,
	installSaveRouting,
	withSaveSession,
} from "./shared-saves.mjs?ranked-only-v1";

const GAME_ROOT = "public-celeste-ranked-v1";
const statusElement = document.querySelector("#status");
const progressElement = document.querySelector("#progress");
const titleElement = document.querySelector("#title");
const retryElement = document.querySelector("#retry");
let phase = "Checking browser support";

retryElement.addEventListener("click", () => location.reload());

function status(message) {
	statusElement.textContent = message;
}

function fail(error) {
	titleElement.textContent = "Could not start Celeste Ranked";
	status(phase + ": " + (error && error.message ? error.message : String(error)));
	statusElement.classList.add("error");
	retryElement.style.display = "inline-block";
	console.error(error);
}

function bytesToHex(bytes) {
	return [...new Uint8Array(bytes)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

async function hashHex(bytes) {
	return bytesToHex(await crypto.subtle.digest("SHA-256", bytes));
}

async function writeText(folder, name, value) {
	const file = await folder.getFileHandle(name, { create: true });
	const writer = await file.createWritable();
	try {
		await writer.write(value);
		await writer.close();
	} catch (error) {
		await writer.abort().catch(() => {});
		throw error;
	}
}

async function writeBytes(folder, name, bytes) {
	const file = await folder.getFileHandle(name, { create: true });
	const writer = await file.createWritable();
	try {
		await writer.write(bytes);
		await writer.close();
	} catch (error) {
		await writer.abort().catch(() => {});
		throw error;
	}
}

async function backupAndRemoveLegacyCelesteDll(root) {
	let legacy;
	try {
		legacy = await root.getFileHandle("Celeste.dll");
	} catch (error) {
		if (error.name === "NotFoundError") return;
		throw error;
	}
	const original = await legacy.getFile();
	const bytes = await original.arrayBuffer();
	const hash = await hashHex(bytes);
	const backupName = ".PublicLegacyCeleste-" + hash.slice(0, 16) + ".dll.bak";
	let backup;
	try {
		backup = await root.getFileHandle(backupName);
	} catch (error) {
		if (error.name !== "NotFoundError") throw error;
		await writeBytes(root, backupName, bytes);
		backup = await root.getFileHandle(backupName);
	}
	const preserved = await backup.getFile();
	if (preserved.size !== original.size || (await hashHex(await preserved.arrayBuffer())) !== hash) {
		throw new Error("The existing Celeste assembly could not be backed up safely. It was left untouched.");
	}
	await root.removeEntry("Celeste.dll");
}

class ByteReader {
	constructor(stream) {
		this.reader = stream.getReader();
		this.pending = new Uint8Array();
	}

	async piece(limit) {
		if (!this.pending.length) {
			const result = await this.reader.read();
			if (result.done || !result.value) {
				throw new Error("The Celeste package download ended unexpectedly. Retry the launch.");
			}
			this.pending = result.value;
		}
		const part = this.pending.subarray(0, limit);
		this.pending = this.pending.subarray(part.length);
		return part;
	}

	async exact(size) {
		const result = new Uint8Array(size);
		let offset = 0;
		while (offset < size) {
			const part = await this.piece(size - offset);
			result.set(part, offset);
			offset += part.length;
		}
		return result;
	}
}

async function extractTar(stream, root, onFile) {
	const reader = new ByteReader(stream);
	const decoder = new TextDecoder();
	const field = (bytes) => decoder.decode(bytes).replace(/\0.*$/, "").trim();
	for (;;) {
		const header = await reader.exact(512);
		if (header.every((byte) => byte === 0)) break;
		const prefix = field(header.subarray(345, 500));
		const name = (prefix ? prefix + "/" : "") + field(header.subarray(0, 100));
		const parts = name.split("/");
		if (
			!name ||
			parts.some((part) => !part || part === "." || part === ".." || part.includes("\\")) ||
			parts.some((part) => ["saves", "cache", "backups"].includes(part.toLowerCase())) ||
			/\.(celeste|pdb|log|sum)$/i.test(name)
		) {
			throw new Error("Unsafe or personal file found in the Celeste package.");
		}
		let checksum = 0;
		for (let index = 0; index < 512; index++) {
			checksum += index >= 148 && index < 156 ? 32 : header[index];
		}
		if (checksum !== parseInt(field(header.subarray(148, 156)), 8)) {
			throw new Error("A Celeste package file failed its integrity check.");
		}
		const size = parseInt(field(header.subarray(124, 136)) || "0", 8);
		if (!Number.isSafeInteger(size) || size < 0 || ![0, 48].includes(header[156])) {
			throw new Error("The Celeste package contains an unsupported file entry.");
		}
		let folder = root;
		for (const part of parts.slice(0, -1)) {
			folder = await folder.getDirectoryHandle(part, { create: true });
		}
		const file = await folder.getFileHandle(parts.at(-1), { create: true });
		const writer = await file.createWritable();
		try {
			let remaining = size;
			while (remaining > 0) {
				const data = await reader.piece(remaining);
				await writer.write(data);
				remaining -= data.length;
			}
			await writer.close();
		} catch (error) {
			await writer.abort().catch(() => {});
			throw error;
		}
		if (size % 512) await reader.exact(512 - (size % 512));
		onFile(name);
	}
	while (!(await reader.reader.read()).done) {}
}

function packageStream(pkg, onProgress) {
	let chunkIndex = 0;
	let current = null;
	let offset = 0;
	let loaded = 0;
	return new ReadableStream({
		async pull(controller) {
			try {
				if (!current || offset >= current.length) {
					if (chunkIndex >= pkg.chunks.length) {
						controller.close();
						return;
					}
					const chunk = pkg.chunks[chunkIndex++];
					let lastError;
					for (let attempt = 1; attempt <= 3; attempt++) {
						phase = "Downloading Celeste data chunk " + chunkIndex + " of " + pkg.chunks.length;
						status(phase + " (attempt " + attempt + " of 3)");
						try {
							const response = await fetch(chunk.url, { cache: "no-cache" });
						if (!response.ok) throw new Error("HTTP " + response.status);
						const bytes = new Uint8Array(await response.arrayBuffer());
						if (bytes.length !== chunk.size) {
							throw new Error("incomplete download (" + bytes.length + " of " + chunk.size + " bytes)");
						}
						if ((await hashHex(bytes)) !== chunk.sha256) {
							throw new Error("SHA-256 integrity check failed");
						}
						current = bytes;
						break;
					} catch (error) {
						lastError = error;
						if (attempt === 3) {
							throw new Error("Could not download a verified Celeste base-game chunk. " + (error?.message || String(error)));
						}
						await new Promise((resolve) => setTimeout(resolve, attempt * 500));
					}
				}
				offset = 0;
				loaded += current.length;
				onProgress(loaded / pkg.bytes);
			}
				const end = Math.min(offset + 65536, current.length);
				controller.enqueue(current.subarray(offset, end));
				offset = end;
			} catch (error) {
				controller.error(error);
			}
		},
	}).pipeThrough(new DecompressionStream("gzip"));
}

async function installBaseGame(root, base) {
	const marker = ".PublicPackage-" + base.id;
	try {
		await root.getFileHandle(marker);
		progressElement.value = 86;
		return;
	} catch (error) {
		if (error.name !== "NotFoundError") throw error;
	}
	phase = "Preparing the Celeste base game";
	status("Downloading and installing the Celeste base game. This first download is large.");
	let lastUpdate = 0;
	await extractTar(
		packageStream(base, (fraction) => {
			progressElement.value = fraction * 86;
		}),
		root,
		(name) => {
			if (performance.now() - lastUpdate > 300) {
				status("Installing Celeste data: " + name);
				lastUpdate = performance.now();
			}
		}
	);
	const content = await root.getDirectoryHandle("Content");
	for (const name of ["Dialog", "Effects", "FMOD", "Graphics", "Maps", "Monocle", "Overworld", "Tutorials"]) {
		await content.getDirectoryHandle(name);
	}
	await root.getFileHandle("Celeste.exe");
	await root.getFileHandle(".ContentExists", { create: true });
	await writeText(root, marker, base.id);
}

async function installRankedMods(mods, packages) {
	if (!Array.isArray(packages) || packages.length !== 13) {
		throw new Error("The Celeste Ranked package list is incomplete.");
	}
	const allowList = new Set(packages.map((pkg) => pkg.file));
	for await (const [name, entry] of mods.entries()) {
		if (!allowList.has(name)) {
			await mods.removeEntry(name, { recursive: entry.kind === "directory" });
		}
	}
	for (let index = 0; index < packages.length; index++) {
		const pkg = packages[index];
		const target = await mods.getFileHandle(pkg.file, { create: true });
		try {
			const current = await target.getFile();
			if (current.size === pkg.size && (await hashHex(await current.arrayBuffer())) === pkg.sha256) {
				progressElement.value = 86 + ((index + 1) / packages.length) * 12;
				continue;
			}
		} catch (error) {
			if (error.name !== "NotFoundError") throw error;
		}
		phase = "Installing " + pkg.label;
		status("Installing the Celeste Ranked mod set (" + (index + 1) + " of " + packages.length + "): " + pkg.label);
		const response = await fetch("./mods/" + encodeURIComponent(pkg.file), { cache: "no-cache" });
		if (!response.ok) throw new Error(pkg.label + " download failed (HTTP " + response.status + ").");
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes.byteLength !== pkg.size || (await hashHex(bytes)) !== pkg.sha256) {
			throw new Error(pkg.label + " failed its size or SHA-256 integrity check.");
		}
		await writeBytes(mods, pkg.file, bytes);
		progressElement.value = 86 + ((index + 1) / packages.length) * 12;
	}
}

async function waitForGameReady(timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (globalThis.gameState?.ready === true) return;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error("The Webleste game runtime did not finish initializing. Retry the launch.");
}

async function waitForEverest(root, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const patched = await root.getFileHandle("CustomCeleste.dll");
			const patchedFile = await patched.getFile();
			const everest = await root.getDirectoryHandle("Celeste");
			const everestFolder = await everest.getDirectoryHandle("Everest");
			await everestFolder.getFileHandle("Celeste.Mod.mm.dll");
			if (patchedFile.size > 0 && globalThis.gameState?.hasEverest) return;
		} catch (error) {
			if (!["NotFoundError", "TypeMismatchError"].includes(error.name)) throw error;
		}
		status("Installing and patching Everest for the Ranked mod set…");
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error("Everest did not finish installing. Retry the launch and check the browser console if it repeats.");
}

async function installEverestFiles(root, patcher) {
	try {
		const celeste = await root.getDirectoryHandle("Celeste");
		const everest = await celeste.getDirectoryHandle("Everest");
		const assembly = await everest.getFileHandle("Celeste.Mod.mm.dll");
		if ((await assembly.getFile()).size > 0) return;
	} catch (error) {
		if (!["NotFoundError", "TypeMismatchError"].includes(error.name)) throw error;
	}

	try {
		await root.getFileHandle("everest.zip");
	} catch (error) {
		if (error.name !== "NotFoundError") throw error;
		const proxyFetch = globalThis.epoxyFetch;
		if (typeof proxyFetch !== "function") {
			throw new Error("The Webleste download proxy was not ready to fetch Everest.");
		}
		phase = "Downloading stable Everest";
		status("Downloading the current stable Everest build…");
		const updater = await proxyFetch("https://everestapi.github.io/everestupdater.txt");
		if (!updater.ok) throw new Error(`Everest version lookup failed (HTTP ${updater.status}).`);
		const versionsUrl = (await updater.text()).trim();
		if (!versionsUrl) throw new Error("Everest did not provide its version list URL.");
		const versionsResponse = await proxyFetch(`${versionsUrl}?supportsNativeBuilds=true`);
		if (!versionsResponse.ok) throw new Error(`Everest version list failed (HTTP ${versionsResponse.status}).`);
		const versions = await versionsResponse.json();
		const build = versions.find((item) => item.branch === "stable");
		if (!build?.mainDownload) throw new Error("No stable Everest build is currently available.");
		const archiveResponse = await proxyFetch(build.mainDownload);
		if (!archiveResponse.ok) throw new Error(`Everest download failed (HTTP ${archiveResponse.status}).`);
		const archive = await archiveResponse.arrayBuffer();
		if (!archive.byteLength) throw new Error("Everest download was empty.");
		await writeBytes(root, "everest.zip", archive);
	}

	phase = "Extracting Everest files";
	status("Installing the stable Everest loader…");
	if (!(await patcher.ExtractEverest())) {
		throw new Error("Webleste could not extract the Everest download.");
	}
	const celeste = await root.getDirectoryHandle("Celeste");
	const everest = await celeste.getDirectoryHandle("Everest");
	const assembly = await everest.getFileHandle("Celeste.Mod.mm.dll");
	if (!(await assembly.getFile()).size) throw new Error("Everest extracted without its loader assembly.");
}

async function installEverestAndPatch(root) {
	const marker = ".PublicPatch-celeste-ranked-v1";
	try {
		await root.getFileHandle(marker);
		const patched = await root.getFileHandle("CustomCeleste.dll");
		const patchedFile = await patched.getFile();
		const celeste = await root.getDirectoryHandle("Celeste");
		const everest = await celeste.getDirectoryHandle("Everest");
		await everest.getFileHandle("Celeste.Mod.mm.dll");
		if (patchedFile.size > 0) return;
	} catch (error) {
		if (!["NotFoundError", "TypeMismatchError"].includes(error.name)) throw error;
	}

	phase = "Installing Everest for Celeste Ranked";
	status("Preparing stable Everest and applying the browser patch…");
	await backupAndRemoveLegacyCelesteDll(root);
	const patcher = globalThis.wasm?.exports?.Patcher;
	if (typeof patcher?.PatchCeleste !== "function") {
		throw new Error("The Webleste patcher was not available after runtime initialization.");
	}
	await installEverestFiles(root, patcher);
	const success = await patcher.PatchCeleste(true);
	if (!success) throw new Error("Webleste could not install Everest and patch the Celeste executable.");
	if (globalThis.gameState) globalThis.gameState.hasEverest = true;
	await writeText(root, marker, "ranked-everest-ready-v1");
}

async function waitForPlayButton(timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const button = [...document.querySelectorAll("button")].find(
			(item) => item.textContent?.replace(/\s/g, "") === "Play"
		);
		if (button && !button.disabled) return button;
		await new Promise((resolve) => setTimeout(resolve, 150));
	}
	throw new Error("Everest loaded, but the game Play button did not become available.");
}

async function loadGameApp() {
	phase = "Starting the browser game runtime";
	status("Starting the Celeste browser runtime…");
	const response = await fetch("./.vite/manifest.json", { cache: "no-cache" });
	if (!response.ok) throw new Error("The compiled game application manifest could not be loaded.");
	const manifest = await response.json();
	const entry =
		manifest["src/app.tsx"] ||
		Object.entries(manifest).find(([key, value]) => key.endsWith("app.tsx") && value.isEntry)?.[1];
	if (!entry?.file) throw new Error("The compiled Celeste game application entry was not found.");
	for (const cssFile of entry.css || []) {
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = "./" + cssFile;
		document.head.append(link);
	}
	await import("./" + entry.file + "?ranked-only-v1");
}

async function start() {
	phase = "Checking browser support";
	if (!isSecureContext || !navigator.storage?.getDirectory || !globalThis.DecompressionStream) {
		throw new Error("Open this HTTPS page in current desktop Chrome or Edge with site storage enabled.");
	}
	if (!crossOriginIsolated) {
		status("Enabling browser support for the game. This page may reload once…");
		setTimeout(() => {
			if (!crossOriginIsolated) {
				fail(new Error("The game needs service workers and cross-origin isolation. Browser restrictions may be blocking them."));
			}
		}, 15000);
		return;
	}
	const origin = await navigator.storage.getDirectory();
	const root = await origin.getDirectoryHandle(GAME_ROOT, { create: true });
	const manifestResponse = await fetch("./package-manifest.json", { cache: "no-cache" });
	if (!manifestResponse.ok) throw new Error("The Celeste Ranked package manifest could not be loaded.");
	const manifest = await manifestResponse.json();
	if (!manifest.base?.chunks?.length || manifest.rankedMods?.length !== 13) {
		throw new Error("The base game or Celeste Ranked mod package is incomplete.");
	}
	await navigator.storage.persist?.().catch(() => false);
	await withSaveSession(navigator.locks, async () => {
		await installBaseGame(root, manifest.base);
		phase = "Connecting shared browser-local saves";
		status("Connecting the saves shared with your other Celeste browser launchers…");
		await migrateSharedSaves(origin);
		const mods = await installSaveRouting("ranked");
		await installRankedMods(mods, manifest.rankedMods);
		progressElement.value = 100;
		await loadGameApp();
		await waitForGameReady(5 * 60 * 1000);
		await installEverestAndPatch(root);
		await waitForEverest(root, 10 * 60 * 1000);
		const play = await waitForPlayButton(30000);
		phase = "Starting Celeste Ranked";
		titleElement.textContent = "Starting Celeste Ranked";
		status("Everest is ready with Celeste Ranked and its required helpers. Starting the game…");
		document.querySelector("#startup")?.remove();
		document.querySelector('link[href="./public.css"]')?.remove();
		play.click();
		const deadline = Date.now() + 30000;
		while (Date.now() < deadline) {
			if (globalThis.gameState?.playing === true) return;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw new Error("Celeste was prepared, but the game window did not start.");
	});
}

start().catch(fail);
