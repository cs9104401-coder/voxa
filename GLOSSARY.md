# Voxa

Voxa is a Windows voice app: one always-available notch for dictation, an agent and media, plus a dashboard window behind it.

## Language

**Notch**:
The floating surface that shows listening, thinking, response, approval, notifications and media transport.
_Avoid_: Island, hover widget, floating bar

**Pill**:
The rounded shape the notch draws inside its window, which grows and shrinks with state.
_Avoid_: Capsule, blob, bubble

**Overlay window**:
The transparent 720×640 Electron window that hosts the notch, its hit shape and the always-on-top behaviour.
_Avoid_: Notch window (the notch is content, the window is the host)

**Island**:
Retired name for the notch, from before the notch migration. It survives only as the legacy value of `overlayStyle` (`island` vs `notch`), never as a filename or a symbol.
_Avoid_: Island for anything new
