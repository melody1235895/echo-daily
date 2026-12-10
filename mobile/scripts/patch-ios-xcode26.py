"""Patch ExpoModulesJSI JavaScriptObject.swift for Xcode 26.3 Swift 6 strict concurrency."""
from pathlib import Path

target = Path(
    "node_modules/expo-modules-jsi/apple/Sources/ExpoModulesJSI/Runtime/Values/JavaScriptObject.swift"
)
if not target.exists():
    print(f"Skip: {target} not found")
    raise SystemExit(0)

src = target.read_text(encoding="utf-8")

if "_UnsafeSlotBox" in src:
    print("Already patched.")
    raise SystemExit(0)

old = """private func withEncodedValue(
  _ encode: @JavaScriptActor (borrowing JavaScriptValue.Slot, borrowing JavaScriptRuntime) throws -> Void,
  in runtime: Unmanaged<JavaScriptRuntime>,
  _ body: (borrowing facebook.jsi.Value) -> Void
) rethrows {
  try withUnsafeTemporaryAllocation(of: facebook.jsi.Value.self, capacity: 1) { buffer in
    // The isolated closure below runs synchronously on this thread.
    nonisolated(unsafe) let slot = buffer.baseAddress!
    expo.emplaceUndefined(slot)
    defer {
      expo.destroyValues(slot, 1)
    }
    // The runtime can't be deallocated during a call on its JavaScript thread, so it's borrowed without
    // a retain.
    try runtime._withUnsafeGuaranteedRef { runtime in
      try JavaScriptActor.assumeIsolated {
        try encode(JavaScriptValue.Slot(slot), runtime)
      }
    }
    body(slot.pointee)
  }
}"""

new = """private struct _UnsafeSlotBox: @unchecked Sendable {
  let ptr: UnsafeMutablePointer<facebook.jsi.Value>
}

private func withEncodedValue(
  _ encode: @JavaScriptActor (borrowing JavaScriptValue.Slot, borrowing JavaScriptRuntime) throws -> Void,
  in runtime: Unmanaged<JavaScriptRuntime>,
  _ body: (borrowing facebook.jsi.Value) -> Void
) rethrows {
  try withUnsafeTemporaryAllocation(of: facebook.jsi.Value.self, capacity: 1) { buffer in
    // The isolated closure below runs synchronously on this thread.
    let slot = buffer.baseAddress!
    let slotBox = _UnsafeSlotBox(ptr: slot)
    expo.emplaceUndefined(slot)
    defer {
      expo.destroyValues(slot, 1)
    }
    // The runtime can't be deallocated during a call on its JavaScript thread, so it's borrowed without
    // a retain.
    try runtime._withUnsafeGuaranteedRef { runtime in
      try JavaScriptActor.assumeIsolated {
        try encode(JavaScriptValue.Slot(slotBox.ptr), runtime)
      }
    }
    body(slot.pointee)
  }
}"""

# Normalize CRLF just in case
normalized = src.replace("\r\n", "\n")
if old not in normalized:
    raise SystemExit("ERROR: Expected withEncodedValue snippet not found in JavaScriptObject.swift")

target.write_text(normalized.replace(old, new, 1), encoding="utf-8")
print("Patched JavaScriptObject.swift successfully for Xcode 26.3 Swift 6.")
