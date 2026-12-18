"""Check the public Ranked mod set and its browser Everest runtime."""
from __future__ import annotations

import gzip
import hashlib
import json
import re
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "public-site"
GAME = SITE / "game"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    manifest = json.loads((GAME / "package-manifest.json").read_text(encoding="utf-8"))
    executable = manifest["celesteExecutable"]
    assert executable == {"url": "https://a-faus.github.io/celeste-browser/data/Celeste.exe", "size": 2573824, "sha256": "3ee734ec8c767f638e9a7c2cbc07109f0a0bf1eb1973dbe447e99144ca9e7dd9"}
    runtime = manifest["everestRuntime"]
    assert runtime["id"] == "everest-framework-v2-6722"
    assert runtime["version"] == "1.6722.0"
    assert len(runtime["chunks"]) == 1
    chunk = runtime["chunks"][0]
    archive = GAME / chunk["url"].removeprefix("./")
    assert archive.is_file()
    assert archive.stat().st_size == chunk["size"] == runtime["bytes"]
    assert sha256(archive) == chunk["sha256"]

    required_runtime = {
        "CustomCeleste.dll",
        "Celeste/Everest/Celeste.Mod.mm.dll",
        "Celeste/Everest/Celeste.Mod.mm.deps.json",
        "Celeste/Everest/MMHOOK_Celeste.dll",
        "Celeste/Everest/MonoMod.RuntimeDetour.dll",
        "Celeste/Everest/MonoMod.Core.dll",
        "Celeste/Everest/EverestSplash/EverestSplash.dll",
        "Celeste/Everest/LICENSE.txt",
        "FNA.dll",
        "Microsoft.Xna.Framework.dll",
    }
    names: list[str] = []
    with gzip.open(archive, "rb") as compressed, tarfile.open(fileobj=compressed, mode="r|") as package:
        for member in package:
            name = member.name.removeprefix("./")
            if name == "Celeste/Everest/Celeste.Mod.mm.dll":
                assert hashlib.sha256(package.extractfile(member).read()).hexdigest() == runtime["assemblySha256"]
            elif name == "Celeste/Everest/MMHOOK_Celeste.dll":
                assert hashlib.sha256(package.extractfile(member).read()).hexdigest() == runtime["hookSha256"]
            path = PurePosixPath(name)
            assert member.isfile()
            assert not path.is_absolute() and ".." not in path.parts
            assert not {part.lower() for part in path.parts}.intersection({"saves", "cache", "logs", "backups", ".git"})
            assert not name.lower().endswith((".celeste", ".pdb", ".log", ".sum", ".check"))
            names.append(name)
    assert len(names) == runtime["files"] == len(set(names))
    assert required_runtime.issubset(names)
    assert not any("randomizer" in name.lower() or "/mods/" in name.lower() for name in names)

    mods = manifest["rankedMods"]
    assert len(mods) == 13
    assert len({pkg["file"] for pkg in mods}) == len(mods)
    for pkg in mods:
        archive = GAME / "mods" / pkg["file"]
        assert archive.is_file()
        assert archive.stat().st_size == pkg["size"]
        assert sha256(archive) == pkg["sha256"]
        with zipfile.ZipFile(archive) as package:
            assert package.testzip() is None

    app_manifest = json.loads((GAME / ".vite" / "manifest.json").read_text(encoding="utf-8"))
    app = GAME / app_manifest["src/app.tsx"]["file"]
    assert app.is_file()
    assert "browser mod archives into" in app.read_text(encoding="utf-8")
    assert "DecompressionStream" in app.read_text(encoding="utf-8")
    assert "public-celeste-fallback" in app.read_text(encoding="utf-8")
    assert "Mounted the persistent Celeste package at /libsdl" in app.read_text(encoding="utf-8")
    assert "/libsdl/Celeste/Mods" in app.read_text(encoding="utf-8")
    assert "t.unlink(e),t.writeFile(e,u)" in app.read_text(encoding="utf-8")
    assert "CELESTE_LAUNCHER_BRANDING" in app.read_text(encoding="utf-8")
    assert "Celeste runtime initialization failed" in app.read_text(encoding="utf-8")
    assert "Failed to mount Everest file" in app.read_text(encoding="utf-8")
    assert "Unexpected files in the temporary Celeste folder" not in app.read_text(encoding="utf-8")

    boot = (GAME / "public-boot.mjs").read_text(encoding="utf-8")
    page = (GAME / "index.html").read_text(encoding="utf-8")
    assert "Select Celeste file manually" in page
    assert "Play starts the game automatically." in page
    assert "No Steam installation is needed on this Chromebook." in page
    assert "orig/Celeste.exe" not in page
    assert 'await ensureCelesteExecutable(root, manifest.celesteExecutable);' in boot
    assert "Downloading the shared Celeste executable" in boot
    assert "source.sha256.toLowerCase()" in boot
    assert "manifest.celesteExecutable" in boot
    assert 'await writeBytes(root, "Celeste.exe", bytes)' in boot
    assert '"celeste.dll"' in boot
    assert '".PublicCelesteAssembly-v1"' in boot
    assert "public-boot.mjs?ranked-prebuilt-v33" in page
    assert 'appUrl.searchParams.set("ranked-only-v17"' in boot
    assert 'globalThis.__CELESTE_RUNTIME_ERROR__' in boot
    assert 'globalThis.__CELESTE_LAUNCHER_MODE__ = "ranked"' in boot
    assert 'dotnet-vanilla.js?ranked-runtime-v2' in boot
    assert 'launcher-v9"' in boot
    assert "installEverestRuntime(root, manifest.everestRuntime)" in boot
    assert "backupAndRemoveLegacyCelesteDll(root)" in boot
    assert "prepareExecutablePatchSource()" in boot
    assert "pkg.assemblySha256" in boot
    assert "hookFile.size > 0" in boot
    assert "location.reload()" in boot
    assert "markerValue === pkg.id" in boot
    assert "await syncEverestLoaderAssemblies(root)" in boot
    assert '"Celeste.Mod.mm.dll", "MMHOOK_Celeste.dll"' in boot
    assert "installEverestAndPatch(root, manifest.everestRuntime)" in boot
    assert "PatchCeleste(true)" in boot
    assert 'fs?.readFile?.("/libsdl/CustomCeleste.dll")' in boot
    assert 'fs?.readFile?.("/libsdl/Celeste/Everest/MMHOOK_Celeste.dll")' in boot
    assert 'await writeBytes(root, "CustomCeleste.dll", patchedAssembly)' in boot
    assert 'await writeBytes(everest, "MMHOOK_Celeste.dll", generatedHook)' in boot
    assert 'await writeBytes(root, "MMHOOK_Celeste.dll", generatedHook)' in boot
    assert 'markerValue === expectedMarker' in boot
    assert 'containsAscii(patchedAssembly, "Celeste.Mod.Everest")' in boot
    assert "hasPrepatchedEverestAssembly" not in boot

    runtime_entry = GAME / "_framework" / "dotnet-vanilla.js"
    runtime_native = GAME / "_framework" / "dotnet.native.celeste-ranked-v1.js"
    assert runtime_entry.is_file() and runtime_native.is_file()
    runtime_text = runtime_entry.read_text(encoding="utf-8")
    runtime_match = re.search(r"/\*json-start\*/(.*?)/\*json-end\*/", runtime_text, re.S)
    assert runtime_match is not None, "Ranked vanilla runtime configuration was not found"
    runtime_config = json.loads(runtime_match.group(1))
    runtime_resources = runtime_config["resources"]
    assert runtime_resources["jsModuleNative"][0]["name"] == "dotnet.native.celeste-ranked-v1.js"
    native_text = runtime_native.read_text(encoding="utf-8")
    assert 'await installSaveRouting("ranked");' in native_text
    for resource_group in runtime_resources.values():
        if not isinstance(resource_group, list):
            continue
        for resource in resource_group:
            name = resource.get("name")
            if not name or name.endswith(".wasm"):
                continue
            asset = GAME / "_framework" / name
            assert asset.is_file(), f"missing Ranked runtime dependency {name}"
            expected_hash = resource.get("hash")
            if expected_hash:
                actual_hash = "sha256-" + __import__("base64").b64encode(hashlib.sha256(asset.read_bytes()).digest()).decode()
                assert actual_hash == expected_hash, f"Ranked runtime dependency hash mismatch {name}"
    wasm_hash = runtime_resources["wasmNative"][0]["hash"]
    wasm_digest = hashlib.sha256()
    for index in range(5):
        chunk = GAME / "_framework" / f"dotnet.native.vwx8rc7ccu.wasm{index}.gz"
        assert chunk.is_file(), f"missing Ranked runtime chunk {chunk.name}"
        with gzip.open(chunk, "rb") as compressed:
            for block in iter(lambda: compressed.read(1024 * 1024), b""):
                wasm_digest.update(block)
    actual_wasm_hash = "sha256-" + __import__("base64").b64encode(wasm_digest.digest()).decode()
    assert actual_wasm_hash == wasm_hash, "Ranked runtime WebAssembly chunks failed their integrity check"
    print("PASS: 13 verified Ranked archives and official Everest 1.6722.0 browser runtime.")


if __name__ == "__main__":
    main()
