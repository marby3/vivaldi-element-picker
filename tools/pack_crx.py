#!/usr/bin/env python3
"""Pack the extension as a signed CRX3 with a self-hosted update_url.

Why: load-unpacked installs never auto-update, so every release meant
manually overwriting the folder on each device. A CRX installed in
Vivaldi (drag onto the extensions page) checks the manifest's
update_url every few hours and updates itself when updates.xml names a
newer version signed with the same key.

The private key decides the extension ID. Lose it and no future build
can update installed copies — back it up somewhere safe and never
commit it. The key file lives OUTSIDE the extension folder by default.

Usage:
  pack_crx.py --update-url https://example.com/updates.xml \
              --codebase-url https://example.com/element-picker.crx
Writes dist/element-picker.crx and dist/updates.xml next to the
extension folder, and prints the extension ID.
"""
import argparse
import base64
import hashlib
import io
import json
import struct
import subprocess
import sys
import zipfile
from pathlib import Path

EXT_DIR = Path(__file__).resolve().parent.parent
FILES = ["manifest.json", "background.js", "content.js", "picker.css",
         "popup.html", "popup.js", "README.md", "storage.js"]
DEFAULT_KEY = Path.home() / "workspace" / "vivaldi-element-picker-keys" / "key.pem"


def varint(n):
    out = b""
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out += bytes([b | 0x80])
        else:
            return out + bytes([b])


def field_bytes(number, data):
    return varint((number << 3) | 2) + varint(len(data)) + data


def ensure_key(key_path):
    if key_path.exists():
        return
    key_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["openssl", "genrsa", "-out", str(key_path), "2048"],
                   check=True, capture_output=True)
    key_path.chmod(0o600)
    print(f"generated new signing key: {key_path}")
    print("BACK THIS KEY UP — losing it means installed copies can never update.")


def public_key_der(key_path):
    return subprocess.run(
        ["openssl", "rsa", "-in", str(key_path), "-pubout", "-outform", "DER"],
        check=True, capture_output=True).stdout


def sign(key_path, data):
    return subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", str(key_path)],
        input=data, check=True, capture_output=True).stdout


def extension_id(pub_der):
    crx_id = hashlib.sha256(pub_der).digest()[:16]
    return crx_id, "".join(chr(ord("a") + int(c, 16)) for c in crx_id.hex())


def build_zip(pub_der, update_url):
    manifest = json.loads((EXT_DIR / "manifest.json").read_text())
    manifest["key"] = base64.b64encode(pub_der).decode()
    if update_url:
        manifest["update_url"] = update_url
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name in FILES:
            if name == "manifest.json":
                z.writestr(name, json.dumps(manifest, ensure_ascii=False, indent=2))
            else:
                z.writestr(name, (EXT_DIR / name).read_bytes())
    return buf.getvalue(), manifest["version"]


def pack_crx3(key_path, pub_der, zip_bytes):
    crx_id, ext_id = extension_id(pub_der)
    signed_header_data = field_bytes(1, crx_id)
    to_sign = (b"CRX3 SignedData\x00"
               + struct.pack("<I", len(signed_header_data))
               + signed_header_data + zip_bytes)
    proof = field_bytes(1, pub_der) + field_bytes(2, sign(key_path, to_sign))
    header = field_bytes(2, proof) + field_bytes(10000, signed_header_data)
    crx = b"Cr24" + struct.pack("<II", 3, len(header)) + header + zip_bytes
    return crx, ext_id


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--key", type=Path, default=DEFAULT_KEY)
    ap.add_argument("--update-url", required=True,
                    help="URL of updates.xml, baked into the manifest")
    ap.add_argument("--codebase-url", required=True,
                    help="URL the .crx will be downloadable from")
    ap.add_argument("--out-dir", type=Path, default=EXT_DIR.parent / "vivaldi-element-picker-dist")
    args = ap.parse_args()

    ensure_key(args.key)
    pub_der = public_key_der(args.key)
    zip_bytes, version = build_zip(pub_der, args.update_url)
    crx, ext_id = pack_crx3(args.key, pub_der, zip_bytes)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    crx_path = args.out_dir / "element-picker.crx"
    crx_path.write_bytes(crx)
    updates = (
        "<?xml version='1.0' encoding='UTF-8'?>\n"
        "<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>\n"
        f"  <app appid='{ext_id}'>\n"
        f"    <updatecheck codebase='{args.codebase_url}' version='{version}' />\n"
        "  </app>\n</gupdate>\n")
    (args.out_dir / "updates.xml").write_text(updates)
    print(f"version: {version}")
    print(f"extension ID: {ext_id}")
    print(f"wrote {crx_path} ({len(crx)} bytes)")
    print(f"wrote {args.out_dir / 'updates.xml'}")


if __name__ == "__main__":
    sys.exit(main())
