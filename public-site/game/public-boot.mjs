import {
	migrateSharedSaves,
	installSaveRouting,
	withSaveSession,
} from "./shared-saves.mjs?ranked-only-v2";

const GAME_ROOT = "public-celeste-ranked-v1";
const PATCHED_RUNTIME_RELOAD_KEY = "public-celeste-ranked-patched-runtime-reloaded-v10";
const statusElement = document.querySelector("#status");
const progressElement = document.querySelector("#progress");
const titleElement = document.querySelector("#title");
const retryElement = document.querySelector("#retry");
let phase = "Checking browser support";

retryElement.addEventListener("click", () => {
	sessionStorage.removeItem(PATCHED_RUNTIME_RELOAD_KEY);
	location.reload();
});

function status(message) {
	statusElement.textContent = message;
}

function fail(error) {
	sessionStorage.removeItem(PATCHED_RUNTIME_RELOAD_KEY);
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

function containsAscii(bytes, text) {
	const needle = new TextEncoder().encode(text);
	outer: for (let i = 0; i <= bytes.length - needle.length; i++) {
		for (let j = 0; j < needle.length; j++) {
			if (bytes[i + j] !== needle[j]) continue outer;
		}
		return true;
	}
	return false;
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

async function ensureCelesteExecutable(root, source) {
	try {
		const file = await root.getFileHandle("Celeste.exe").then((handle) => handle.getFile());
		const marker = await root.getFileHandle(".PublicCelesteAssembly-v1").then((handle) => handle.getFile()).then((file) => file.text());
		if (file.size > 1024 * 1024 && marker === await hashHex(await file.arrayBuffer())) return;
	} catch (error) {
		if (!["NotFoundError", "TypeMismatchError"].includes(error.name)) throw error;
	}
	phase = "Downloading the shared Celeste executable";
	status("Loading the shared Celeste browser executable…");
	try {
		if (!source?.url || !Number.isInteger(source.size) || !/^[a-f0-9]{64}$/i.test(source.sha256 || "")) {
			throw new Error("The verified Celeste executable details are missing from the package manifest.");
		}
		const response = await fetch(source.url, { cache: "no-cache" });
		if (!response.ok) throw new Error("The shared Celeste executable download failed (HTTP " + response.status + ").");
		const bytes = new Uint8Array(await response.arrayBuffer());
		const digest = await hashHex(bytes);
		if (bytes.byteLength !== source.size || digest !== source.sha256.toLowerCase() || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
			throw new Error("The shared Celeste executable failed its size, format, or SHA-256 check.");
		}
		await writeBytes(root, "Celeste.exe", bytes);
		await writeText(root, ".PublicCelesteAssembly-v1", digest);
		await root.getFileHandle(".ContentExists", { create: true });
		return;
	} catch (error) {
		phase = "Waiting for Celeste.exe";
		status("Automatic download failed. Select a clean Celeste.exe from your FNA Celeste installation. " + (error?.message || String(error)));
	}
	const button = document.querySelector("#select-celeste-exe");
	const input = document.querySelector("#celeste-exe");
	if (!button || !input) throw new Error("Select a clean Celeste.exe or Celeste.dll from your FNA Celeste installation to continue.");
	button.style.display = "inline-block";
	const selected = await new Promise((resolve, reject) => {
		input.addEventListener("change", () => resolve(input.files?.[0] || null), { once: true });
		input.addEventListener("cancel", () => reject(new Error("Celeste assembly selection was canceled. Choose the file to continue.")), { once: true });
		button.onclick = () => input.click();
	});
	button.style.display = "none";
	input.value = "";
	if (!selected || !["celeste.exe", "celeste.dll"].includes(selected.name.toLowerCase())) throw new Error("Choose a clean Celeste.exe or Celeste.dll from your installed FNA Celeste folder.");
	const bytes = new Uint8Array(await selected.arrayBuffer());
	if (bytes.byteLength < 1024 * 1024 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new Error("The selected Celeste.exe file is invalid or incomplete.");
	await writeBytes(root, "Celeste.exe", bytes);
	await writeText(root, ".PublicCelesteAssembly-v1", await hashHex(bytes));
	await root.getFileHandle(".ContentExists", { create: true });
}

async function syncEverestLoaderAssemblies(root) {
	const celeste = await root.getDirectoryHandle("Celeste");
	const everest = await celeste.getDirectoryHandle("Everest");
	for (const name of ["Celeste.Mod.mm.dll", "MMHOOK_Celeste.dll"]) {
		const source = await everest.getFileHandle(name).then((handle) => handle.getFile());
		await writeBytes(root, name, await source.arrayBuffer());
	}
}

async function backupAndRemoveLegacyCelesteDll(root) {
	let legacy;
	try { legacy = await root.getFileHandle("Celeste.dll"); }
	catch (error) {
		if (error.name !== "NotFoundError") throw error;
	}
	if (!legacy) return;
	const file = await legacy.getFile();
	if (file.size > 0) {
		const bytes = await file.arrayBuffer();
		const hash = await hashHex(bytes);
		const backupName = ".PublicLegacyCeleste-" + hash.slice(0, 16) + ".dll.bak";
		let backup;
		try { backup = await root.getFileHandle(backupName); }
		catch (error) {
			if (error.name !== "NotFoundError") throw error;
			await writeBytes(root, backupName, bytes);
			backup = await root.getFileHandle(backupName);
		}
		const preserved = await backup.getFile();
		if (preserved.size !== file.size || (await hashHex(await preserved.arrayBuffer())) !== hash) {
			throw new Error("The previous Celeste assembly could not be safely backed up. It was left untouched.");
		}
	}
	const executable = await root.getFileHandle("Celeste.exe").then((handle) => handle.getFile());
	if (!executable.size) throw new Error("Celeste.exe is empty. The existing Celeste assembly was kept.");
	await root.removeEntry("Celeste.dll");
}

function prepareExecutablePatchSource() {
	const fs = globalThis.wasm?.Module?.FS;
	if (!fs?.analyzePath || !fs.unlink) throw new Error("The browser game filesystem is not ready for Everest patching.");
	if (fs.analyzePath("/libsdl/Celeste.dll").exists) fs.unlink("/libsdl/Celeste.dll");
	if (!fs.analyzePath("/libsdl/Celeste.exe").exists) throw new Error("Celeste.exe is missing from the browser game filesystem.");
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

async function installEverestRuntime(root, pkg) {
	if (!pkg?.chunks?.length) {
		throw new Error("The verified browser-compatible Everest runtime package is missing.");
	}
	const marker = ".PublicPackage-" + pkg.id;
	let installed = false;
	try {
		const markerFile = await root.getFileHandle(marker);
		const markerValue = await markerFile.getFile().then((file) => file.text());
		const celeste = await root.getDirectoryHandle("Celeste");
		const everest = await celeste.getDirectoryHandle("Everest");
		const runtimeFile = await everest
			.getFileHandle("Celeste.Mod.mm.dll")
			.then((handle) => handle.getFile());
		const hookFile = await everest
			.getFileHandle("MMHOOK_Celeste.dll")
			.then((handle) => handle.getFile());
		installed = markerValue === pkg.id && runtimeFile.size > 0 &&
			(await hashHex(await runtimeFile.arrayBuffer())) === pkg.assemblySha256 && hookFile.size > 0;
	} catch (error) {
		if (!["NotFoundError", "TypeMismatchError"].includes(error.name)) throw error;
	}
	if (installed) {
		await syncEverestLoaderAssemblies(root);
		progressElement.value = 92;
		return;
	}

	phase = "Installing verified Everest " + pkg.version;
	status("Installing the verified official Everest runtime…");
	const celesteRoot = await root.getDirectoryHandle("Celeste", { create: true });
	try {
		await celesteRoot.removeEntry("Everest", { recursive: true });
	} catch (error) {
		if (error.name !== "NotFoundError") throw error;
	}
	const stream = packageStream(pkg, (fraction) => {
		progressElement.value = 86 + fraction * 6;
	});
	let lastUpdate = 0;
	await extractTar(stream, root, (name) => {
		if (performance.now() - lastUpdate > 300) {
			status("Installing Everest runtime: " + name);
			lastUpdate = performance.now();
		}
	});
	await syncEverestLoaderAssemblies(root);
	const installedCeleste = await root.getDirectoryHandle("Celeste");
	const everest = await installedCeleste.getDirectoryHandle("Everest");
	await everest.getFileHandle("Celeste.Mod.mm.dll");
	await everest.getFileHandle("Celeste.Mod.mm.deps.json");
	await root.getFileHandle("CustomCeleste.dll");
	await writeText(root, marker, pkg.id);
	progressElement.value = 92;
}

async function ensurePackageFile(folder, pkg, bytes) {
	try {
		const current = await folder.getFileHandle(pkg.file).then((entry) => entry.getFile());
		if (current.size === pkg.size && (await hashHex(await current.arrayBuffer())) === pkg.sha256) return;
	} catch (error) {
		if (error.name !== "NotFoundError") throw error;
	}
	await writeBytes(folder, pkg.file, bytes);
}

async function installRankedMods(mods, packages, runtimeMods) {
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
		let bytes;
		try {
			const current = await target.getFile();
			if (current.size === pkg.size && (await hashHex(await current.arrayBuffer())) === pkg.sha256) {
				bytes = new Uint8Array(await current.arrayBuffer());
			}
		} catch (error) {
			if (error.name !== "NotFoundError") throw error;
		}
		if (!bytes) {
			phase = "Installing " + pkg.label;
			status("Installing the Celeste Ranked mod set (" + (index + 1) + " of " + packages.length + "): " + pkg.label);
			const packageUrl = new URL("./mods/" + encodeURIComponent(pkg.file), document.baseURI);
			packageUrl.searchParams.set("sha256", pkg.sha256);
			const response = await fetch(packageUrl, { cache: "no-store" });
			if (!response.ok) throw new Error(pkg.label + " download failed (HTTP " + response.status + ").");
			bytes = new Uint8Array(await response.arrayBuffer());
			if (bytes.byteLength !== pkg.size || (await hashHex(bytes)) !== pkg.sha256) {
				throw new Error(pkg.label + " failed its size or SHA-256 integrity check.");
			}
			await writeBytes(mods, pkg.file, bytes);
		}
		await ensurePackageFile(runtimeMods, pkg, bytes);
		progressElement.value = 92 + ((index + 1) / packages.length) * 7;
	}
}

async function waitForGameReady(timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (globalThis.gameState?.ready === true) return;
		if (globalThis.__CELESTE_RUNTIME_ERROR__) {
			throw new Error("The browser game failed during startup: " + globalThis.__CELESTE_RUNTIME_ERROR__);
		}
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

async function installEverestAndPatch(root, runtime) {
	await backupAndRemoveLegacyCelesteDll(root);
	prepareExecutablePatchSource();
	const marker = ".PublicPatch-celeste-ranked-" + runtime.id + "-launcher-v9";
	try {
		const markerFile = await root.getFileHandle(marker);
		const markerValue = await markerFile.getFile().then((file) => file.text());
		const patched = await root.getFileHandle("CustomCeleste.dll");
		const patchedFile = await patched.getFile();
		const celeste = await root.getDirectoryHandle("Celeste");
		const everest = await celeste.getDirectoryHandle("Everest");
		const runtimeAssembly = await everest.getFileHandle("Celeste.Mod.mm.dll");
		const runtimeFile = await runtimeAssembly.getFile();
		const patchedBytes = new Uint8Array(await patchedFile.arrayBuffer());
		const nestedHook = await everest.getFileHandle("MMHOOK_Celeste.dll").then((handle) => handle.getFile());
		const rootHook = await root.getFileHandle("MMHOOK_Celeste.dll").then((handle) => handle.getFile());
		const nestedHookBytes = new Uint8Array(await nestedHook.arrayBuffer());
		const rootHookBytes = new Uint8Array(await rootHook.arrayBuffer());
		const expectedMarker = `${runtime.id}:launcher-v9:${await hashHex(patchedBytes)}:${await hashHex(nestedHookBytes)}`;
		if (markerValue === expectedMarker && patchedBytes.length > 0 && containsAscii(patchedBytes, "Celeste.Mod.Everest") &&
			nestedHookBytes.length > 0 && await hashHex(rootHookBytes) === await hashHex(nestedHookBytes) &&
			runtimeFile.size > 0 && (await hashHex(await runtimeFile.arrayBuffer())) === runtime.assemblySha256) return false;
	} catch (error) {
		if (!["NotFoundError", "TypeMismatchError"].includes(error.name)) throw error;
	}

	phase = "Installing Everest for Celeste Ranked";
	status("Applying the browser patch to official Everest " + runtime.version + "…");
	const patcher = globalThis.wasm?.exports?.Patcher;
	if (typeof patcher?.PatchCeleste !== "function") {
		throw new Error("The Webleste patcher was not available after runtime initialization.");
	}
	const success = await patcher.PatchCeleste(true);
	if (!success) {
		await root.removeEntry(".PublicCelesteAssembly-v1").catch(() => {});
		throw new Error("Webleste could not patch this Celeste file using official Everest " + runtime.version + ". Retry with the clean original, such as orig/Celeste.exe from an Everest install.");
	}
	const fs = globalThis.wasm?.Module?.FS;
	const patchedAssembly = fs?.readFile?.("/libsdl/CustomCeleste.dll");
	const generatedHook = fs?.readFile?.("/libsdl/Celeste/Everest/MMHOOK_Celeste.dll");
	if (!patchedAssembly?.length || !containsAscii(patchedAssembly, "Celeste.Mod.Everest")) {
		throw new Error("Everest reported a successful patch, but its loader code is missing from the output assembly.");
	}
	if (!generatedHook?.length) throw new Error("Everest reported a successful patch, but its generated hook assembly is missing.");
	const everest = await root.getDirectoryHandle("Celeste").then((folder) => folder.getDirectoryHandle("Everest"));
	await writeBytes(root, "CustomCeleste.dll", patchedAssembly);
	await writeBytes(everest, "MMHOOK_Celeste.dll", generatedHook);
	await writeBytes(root, "MMHOOK_Celeste.dll", generatedHook);
	const patchValue = `${runtime.id}:launcher-v9:${await hashHex(patchedAssembly)}:${await hashHex(generatedHook)}`;
	await writeText(root, marker, patchValue);
	return true;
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
		link.href = new URL(cssFile, document.baseURI).href;
		document.head.append(link);
	}
	const appUrl = new URL(entry.file, document.baseURI);
		appUrl.searchParams.set("ranked-only-v17", "");
	globalThis.__CELESTE_RANKED_INSTANCE_BOOT__ = true;
	globalThis.__CELESTE_LAUNCHER_MODE__ = "ranked";
	globalThis.__CELESTE_DOTNET_URL__ = new URL(
		"./_framework/dotnet-vanilla.js?ranked-runtime-v2",
		document.baseURI
	).href;
	const rankedUrl = new URL(location.href);
	rankedUrl.searchParams.set("ranked", "1");
	rankedUrl.searchParams.set("prepatched", "1");
	rankedUrl.searchParams.set("mods", "1");
	rankedUrl.searchParams.set("mode", "ranked");
	history.replaceState(history.state, "", rankedUrl);
	await import(appUrl.href);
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
	const manifestResponse = await fetch("./package-manifest.json?launch=" + Date.now(), { cache: "no-store" });
	if (!manifestResponse.ok) throw new Error("The Celeste Ranked package manifest could not be loaded.");
	const manifest = await manifestResponse.json();
	if (!manifest.base?.chunks?.length || !manifest.everestRuntime?.chunks?.length || manifest.rankedMods?.length !== 13) {
		throw new Error("The base game, shared Celeste executable, verified Everest runtime, or Celeste Ranked mod package is incomplete.");
	}
	await ensureCelesteExecutable(root, manifest.celesteExecutable);
	await navigator.storage.persist?.().catch(() => false);
	await withSaveSession(navigator.locks, async () => {
		await installBaseGame(root, manifest.base);
		await installEverestRuntime(root, manifest.everestRuntime);
		phase = "Connecting shared browser-local saves";
		status("Connecting the saves shared with your other Celeste browser launchers…");
		await migrateSharedSaves(origin);
		const celeste = await root.getDirectoryHandle("Celeste", { create: true });
		const runtimeMods = await celeste.getDirectoryHandle("Mods", { create: true });
		const rankedSaves = await root.getDirectoryHandle("CelesteRanked", { create: true });
		await rankedSaves.getDirectoryHandle("Saves", { create: true });
		const mods = await installSaveRouting("ranked");
		await installRankedMods(mods, manifest.rankedMods, runtimeMods);
		progressElement.value = 100;
		await loadGameApp();
		await waitForGameReady(5 * 60 * 1000);
		const patched = await installEverestAndPatch(root, manifest.everestRuntime);
		if (patched) {
			sessionStorage.setItem(PATCHED_RUNTIME_RELOAD_KEY, "1");
			status("Restarting Celeste to load the verified Everest runtime…");
			location.reload();
			return;
		}
		if (sessionStorage.getItem(PATCHED_RUNTIME_RELOAD_KEY) !== "1") {
			sessionStorage.setItem(PATCHED_RUNTIME_RELOAD_KEY, "1");
			phase = "Mounting the patched Celeste runtime";
			status("Celeste is patched. Reloading once to mount its game files…");
			location.reload();
			return;
		}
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
			if (globalThis.gameState?.playing === true) {
				sessionStorage.removeItem(PATCHED_RUNTIME_RELOAD_KEY);
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw new Error("Celeste was prepared, but the game window did not start.");
	});
}

start().catch(fail);
