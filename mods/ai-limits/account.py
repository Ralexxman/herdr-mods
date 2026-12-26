# Prints {"profile", "expected", "live"}: aisw's active Antigravity profile, its email, and the email agy is really logged into.
import ctypes, json, pathlib
from ctypes import wintypes


class Credential(ctypes.Structure):
    _fields_ = [
        ("Flags", wintypes.DWORD), ("Type", wintypes.DWORD), ("TargetName", wintypes.LPWSTR),
        ("Comment", wintypes.LPWSTR), ("LastWritten", wintypes.FILETIME), ("BlobSize", wintypes.DWORD),
        ("Blob", ctypes.POINTER(ctypes.c_char)), ("Persist", wintypes.DWORD), ("AttributeCount", wintypes.DWORD),
        ("Attributes", ctypes.c_void_p), ("TargetAlias", wintypes.LPWSTR), ("UserName", wintypes.LPWSTR),
    ]


def live_secret():
    advapi = ctypes.WinDLL("advapi32")
    found = ctypes.POINTER(Credential)()
    # agy 1.6.4 keeps its login in the -unified entry, older versions in the plain one.
    if not any(advapi.CredReadW(t, 1, 0, ctypes.byref(found)) for t in ("gemini:antigravity-unified", "gemini:antigravity")):
        return "{}"
    try:
        return ctypes.string_at(found.contents.Blob, found.contents.BlobSize).decode("utf-8")
    finally:
        advapi.CredFree(found)


def email(secret):
    return json.loads(secret).get("id_token_email")


aisw = pathlib.Path.home() / ".aisw"
profile = json.loads((aisw / "config.json").read_text("utf-8"))["active"].get("antigravity")
expected = email((aisw / "profiles/antigravity" / profile / "keyring-secret.json").read_text("utf-8")) if profile else None
print(json.dumps({"profile": profile, "expected": expected, "live": email(live_secret())}))
