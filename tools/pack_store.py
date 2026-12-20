#!/usr/bin/env python3
"""Build the Chrome Web Store package (store/element-picker-store.zip).

Differences from the self-hosted build:
- updater.js and its popup section are excluded (remote-code policy;
  the store handles updates).
- manifest has no key/update_url (the store assigns identity/updates).
- name drops the "Vivaldi" trademark: "Element Picker — 要素ブロック".
"""
import json
import re
import zipfile
from pathlib import Path

EXT_DIR = Path(__file__).resolve().parent.parent
FILES = ["background.js", "content.js", "picker.css", "popup.js",
         "storage.js", "icons/icon16.png", "icons/icon32.png",
         "icons/icon48.png", "icons/icon128.png"]


def main():
    manifest = json.loads((EXT_DIR / "manifest.json").read_text())
    manifest.pop("key", None)
    manifest.pop("update_url", None)
    manifest["name"] = "Element Picker — 要素ブロック"
    manifest["description"] = (
        "ページ上の邪魔な要素をタップ／クリックで選んで消す、"
        "小さな要素ピッカー。")

    popup = (EXT_DIR / "popup.html").read_text()
    popup = popup.replace('  <script src="updater.js"></script>\n', "")
    popup = re.sub(r"  <h2>アップデート</h2>.*?(?=  <button id=\"clear-current\">)",
                   "", popup, flags=re.S)
    assert "updater" not in popup and "self-update" not in popup

    out = EXT_DIR / "store" / "element-picker-store.zip"
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json",
                   json.dumps(manifest, ensure_ascii=False, indent=2))
        z.writestr("popup.html", popup)
        for name in FILES:
            z.write(EXT_DIR / name, name)
    print(f"wrote {out} (version {manifest['version']})")


if __name__ == "__main__":
    main()
