# PlatformSpoof

Spoofs your Discord gateway platform so others see a different client icon on your profile.

Available for **Vencord/Equicord** and **BetterDiscord**.


>**Warning:** This plugin modifies Discord's gateway connection to spoof your platform. This is not official Discord behavior and may violate their Terms of Service. Use at your own risk. The author is not responsible for any account restrictions.


## Platforms

| Option | Shows as |
|---|---|
| Off | your real client |
| Desktop (Windows) | Desktop: Online |
| Web / Browser | Web: Online |
| Mobile (Discord Android) | Mobile: Online |
| Meta Quest / VR | VR: Online |
| Console | Console: Online |

Changing the platform takes effect on the next gateway reconnect/restart. It does **not** force a reconnect automatically, because forcing a full IDENTIFY mid-session rebuilds all of Discord's guild state and can freeze/crash the client on accounts with many servers. If you really want to apply it immediately, run `__ps.reconnect()` in the console (not recommended on large accounts).

## Installation

**Vencord**
Drop `index.tsx` into `src/userplugins/PlatformSpoof/index.tsx` and rebuild (`pnpm build`).

**BetterDiscord**
Download The Latest build From [Releases](https://github.com/k1ng0p/PlatformSpoof/releases) and Drop `PlatformSpoof.plugin.js` into your BetterDiscord plugins folder:
- Windows: `%appdata%\BetterDiscord\plugins`
- Linux: `~/.config/BetterDiscord/plugins`
- Mac: `~/Library/Application Support/BetterDiscord/plugins`

Then enable it from the Plugins tab in Discord settings.


## How it works

Discord sends an IDENTIFY payload (op 2) to the gateway on every connection containing `os`, `browser`, and `device` fields. These determine the platform shown to others.

The plugin patches `socket.send()` to intercept every IDENTIFY before it's packed and sent, swapping those fields with the spoofed values.

> **Why it no longer reconnects by itself:** nulling `sessionId` and closing the socket forces a full IDENTIFY instead of a RESUME. RESUME doesn't re-send properties, so a reconnect is the only way to re-apply them mid-session — but a full re-IDENTIFY makes Discord rebuild every guild from scratch while the UI is live. On accounts with a lot of servers that memory spike can hang or crash the renderer. Use `__ps.reconnect()` manually only if you accept that risk, or use the built-in `PlatformSpoofer` Plugin which applies the spoof at startup.

## Console helpers

Same on both versions:

```js
__ps.status()     // patch state, current platform, session info
__ps.reconnect()  // force re-IDENTIFY manually
__ps.sessions()   // check clientInfo on all active sessions
```
