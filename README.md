# Muse Account Manager

An unofficial Windows desktop app for managing many Muse accounts in one place. Each account gets its own persistent, isolated Chromium session partition, so cookies, local storage, IndexedDB, cache, service workers, permissions, and proxy settings do not leak between accounts.

> Use only accounts you own or are authorized to manage, and follow Meta/Muse terms for those accounts. This project is not affiliated with or endorsed by Meta.

## Features

- **Isolated account sessions** using Electron `persist:` session partitions.
- **Tabs and split view**: switch accounts, show two side by side, hide the sidebar with the button or `Ctrl+B`, and use `Ctrl+Tab` / `Ctrl+1…9`.
- **Own window** for any account, sharing that account’s isolated session and route.
- **Tray mode**: closing the main window hides it to the Windows tray by default.
- **Per-account network routing**
  - Direct connection
  - Proxy pool with HTTP, HTTPS, SOCKS4, and SOCKS5 proxies
  - Proxy testing with outgoing IP, country, timezone, and latency
  - SSH/VPS tunnel using Windows OpenSSH dynamic forwarding (`ssh -N -D 127.0.0.1:<port> user@vps`)
- **Route confirmation before opening Muse**: outgoing IP, country, city/region when available, timezone, network/ISP, and route label.
- **Browser timezone matching**: match the route IP timezone, use the Windows timezone, or set a custom IANA timezone.
- **Skill library**: save, edit, delete, and search reusable prompts; send a prompt into a chosen account, with optional automatic Send click.
- **Encrypted backup/restore** for accounts, proxies, skills, settings, and optionally Chromium session files. Backup files use scrypt + AES-256-GCM.
- **Windows notifications** for new Muse replies/activity in unfocused accounts.
- **Autostart** with Windows, optionally starting hidden in the tray.

## Run in development

Requirements:

- Windows 10 version 2004+ or Windows 11 recommended
- Node.js 20+
- Windows OpenSSH client for SSH/VPS tunnels (`ssh.exe`, included with modern Windows)

```powershell
cd muse-account-manager
npm install
npm test
npm start
```

## Build a Windows installer

On a Windows machine:

```powershell
cd muse-account-manager
npm install
npm run dist
```

The NSIS installer is written to `dist/`. For Windows on ARM:

```powershell
npm run dist:arm64
```

The installer is unsigned by default, so Windows SmartScreen may warn on first run. For distribution, code-sign the app/installer and change `build.appId` in `package.json` to an ID you control.

## First use

1. Optional: open **Proxy pool**, add a proxy, and click **Test proxy**.
2. Click **＋** in the sidebar and add an account label.
3. Choose **Direct**, **Proxy from pool**, or **SSH / VPS tunnel**.
4. Click **Open**. The app starts the route, checks the outgoing IP/country/timezone, and asks you to confirm before loading `https://muse.ai`.
5. Sign in to that Muse account inside the isolated session.
6. Repeat for other accounts. Use **Split** to place two accounts side by side, or **Window** to open one separately.

## SSH/VPS tunnels

The app starts a local SOCKS5 proxy through SSH dynamic port forwarding and assigns that SOCKS proxy only to the selected account session.

Example equivalent command:

```powershell
ssh -N -D 127.0.0.1:1080 -p 22 -i C:\Users\you\.ssh\id_ed25519 ubuntu@your-vps.example.com
```

Notes:

- Key or SSH-agent authentication is supported. Password-only SSH login is not stored or automated.
- The VPS must allow SSH TCP forwarding. On many servers this is `AllowTcpForwarding yes` in `sshd_config`.
- First connection uses `StrictHostKeyChecking=accept-new`. Verify the VPS host key through your provider if this matters to you.
- If the tunnel drops, close/reopen the account or edit its route to restart it.

## Proxy authentication

Proxy usernames are stored in the local app data file. Proxy passwords are encrypted with Electron `safeStorage`, which uses Windows DPAPI. The renderer never receives saved proxy passwords.

Chromium proxy rules contain only `scheme://host:port`; credentials are supplied through Electron’s proxy login event when Chromium asks for them.

## IP, country, and timezone check

Before opening an account, the app sends an HTTPS JSON request through that account’s session/route to the lookup URL in Settings. The default is `https://ipwho.is/`, which returns the outgoing IP, country, and timezone.

You can replace it with another HTTPS JSON endpoint that returns fields such as:

```json
{
  "ip": "203.0.113.8",
  "country": "Netherlands",
  "country_code": "NL",
  "timezone": { "id": "Europe/Amsterdam" }
}
```

If the check fails, the confirmation dialog says so and lets you cancel or explicitly open anyway.

Timezone matching uses Chromium’s `Emulation.setTimezoneOverride`. It is best-effort: some pages may need a reload, and it does not change the Windows system timezone.

## Skill prompts

Skills are local prompt templates. **Send to account** inserts the prompt into the Muse composer using generic DOM heuristics because Muse does not provide a public desktop prompt-injection API for this use case. If automatic Send cannot find an enabled Send button, the prompt is left inserted for manual review.

If Muse changes its page structure, prompt insertion may need updated selectors in `src/lib/prompt-script.js`.

## Backup and restore

**Settings & backup → Export backup** creates a `.mambak` file encrypted with your password.

Included:

- Accounts and route assignments
- Proxy pool entries, including proxy passwords inside the encrypted backup
- Skills
- Settings and UI state
- Optionally, Chromium session/profile files under the app’s `Partitions` folder plus `Local State`, excluding caches and lock files

Restore replaces local app data and restarts the app. Session restore works best on the same Windows user because Chromium cookie encryption is tied to Windows DPAPI/`Local State`. On another Windows user or machine, account definitions and skills restore, but Muse sessions may require signing in again.

Keep the backup password somewhere safe. There is no recovery if it is lost.

## Local data and isolation limits

App data is stored under Electron’s per-user `userData` folder for **Muse Account Manager**. Each account uses a partition named like:

```text
persist:muse-account-<account-id>
```

Isolation covers Chromium web storage and network settings for pages in that partition. It does not isolate:

- The Windows user account itself
- Downloads saved to the shared Downloads folder
- Clipboard contents you copy/paste
- Device-bound passkeys or platform authenticators shared by Windows
- Anything you intentionally share between accounts

Clearing an account session signs that account out in this app and clears its web storage without touching other accounts.

## Notifications

The app watches account pages for page-created notifications, unread title counts, and settled assistant-reply changes. Notifications are shown only when the account is not focused. Because this is DOM-based, Muse UI changes can affect reply detection.

## Project layout

```text
src/main.js                 Electron main process, sessions, routing, tray, backup
src/preload.js              Safe IPC bridge for the manager UI
src/account-preload.js      Reply/notification watcher inside Muse pages
src/renderer/               Manager UI
src/lib/crypto-backup.js    scrypt + AES-256-GCM backup encryption
src/lib/proxy.js            Proxy/SSH validation and IP lookup parsing
src/lib/prompt-script.js    Muse composer insertion script builder
test/core.test.js           Node tests for core logic
```

## Troubleshooting

- **Proxy test fails**: verify scheme, host, port, username/password, and whether the proxy allows HTTPS `CONNECT` or SOCKS5 UDP/TCP as needed.
- **SSH tunnel times out**: test the same `ssh -N -D ...` command in PowerShell, check the key permissions, VPS firewall, and `AllowTcpForwarding`.
- **Muse login loops**: clear that account’s session from Edit account → Clear login session, then sign in again. Also confirm the route did not change mid-login.
- **Prompt does not insert**: open a Muse chat first so the composer exists, then send the skill again.
- **Autostart does nothing in development**: build/install the app first; the app intentionally does not register the development Electron binary.
