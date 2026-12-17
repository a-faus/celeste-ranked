"""Check the public Ranked mod set and its browser Everest runtime."""
from __future__ import annotations

import gzip
import hashlib
import json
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
    assert "Unexpected files in the temporary Celeste folder" not in app.read_text(encoding="utf-8")

    boot = (GAME / "public-boot.mjs").read_text(encoding="utf-8")
    page = (GAME / "index.html").read_text(encoding="utf-8")
    assert "Choose game assembly" in page
    assert "managed Celeste.dll" in page
    assert 'await ensureCelesteExecutable(root);' in boot
    assert 'await writeBytes(root, "Celeste.exe", bytes)' in boot
    assert '"celeste.dll"' in boot
    assert '".PublicCelesteAssembly-v1"' in boot
    assert "public-boot.mjs?ranked-prebuilt-v21" in page
    assert 'appUrl.searchParams.set("ranked-only-v10"' in boot
    assert "installEverestRuntime(root, manifest.everestRuntime)" in boot
    assert "backupAndRemoveLegacyCelesteDll(root)" in boot
    assert "prepareExecutablePatchSource()" in boot
    assert "pkg.assemblySha256" in boot and "pkg.hookSha256" in boot
    assert "location.reload()" in boot
    assert "markerValue === pkg.id" in boot
    assert "await syncEverestLoaderAssemblies(root)" in boot
    assert '"Celeste.Mod.mm.dll", "MMHOOK_Celeste.dll"' in boot
    assert "installEverestAndPatch(root, manifest.everestRuntime)" in boot
    assert "PatchCeleste(true)" in boot
    assert '"-launcher-v7"' in boot
    assert "markerValue === runtime.id" in boot
    assert "hasPrepatchedEverestAssembly" not in boot
    print("PASS: 13 verified Ranked archives and official Everest 1.6722.0 browser runtime.")


if __name__ == "__main__":
    main()
