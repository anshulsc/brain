# Getting Started & Self-Hosting

## Prerequisites

- **Node.js 22.12+**
- **Firebase CLI** (`npm install -g firebase-tools`) for local emulators or self-hosted deployments
- **macOS 13+ with Xcode Command Line Tools (`swiftc`)** for building the native desktop app

---

## Option 1: Instant Local Demo (No Account Needed)

```bash
npm install
npm run demo
```

Opens Brain against disposable local Auth + Firestore emulators pre-seeded with realistic sample nodes, graph links, habits, and captures.

- **Username / email:** `demo` (or `demo@brain.local`)
- **Password:** `password`

Stop the command when finished; no cloud project is contacted and nothing persists after exit.

---

## Option 2: Self-Host on Your Own Firebase Project

1. Create a Firebase project with **Authentication (Email/Password)** and **Cloud Firestore** enabled.
2. Create your admin user in Firebase Authentication and copy its **UID**.
3. Copy `.env.example` to `.env` and fill in your Firebase Web App config (`VITE_FIREBASE_*`) and `VITE_OWNER_UID`.
4. Bind `.firebaserc` and `firestore.rules` to your project and admin UID:
   ```bash
   npm run setup:firebase -- --project your-firebase-project --owner-uid YOUR_ADMIN_UID
   ```
5. Deploy rules and composite indexes:
   ```bash
   firebase deploy --only firestore
   ```
6. Run locally or build for static hosting:
   ```bash
   npm run dev
   npm run build
   ```

### Optional Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `VITE_APP_NAME` | `Brain` | Brand title shown on login and mobile bar |
| `VITE_AUTH_EMAIL_DOMAIN` | `brain.local` | Domain appended when signing in with a bare username |
| `VITE_BASE` | `/` (`./` desktop) | Base URL path for subpath deployments (e.g. GitHub Pages) |
| `VITE_COMPANION_APPS` | *(unset)* | Optional JSON array of companion apps for the header switcher |
| `VITE_RTDB_URL` | *(unset)* | Optional Realtime Database URL for read-only workout/budget stats |
| `VITE_ERROR_BEACON_URL` | *(unset)* | Optional RTDB URL for client-side crash beacons |

---

## Use the Mac app

The app from [Releases](https://github.com/anshulsc/brain/releases/latest) asks for two things the first time it opens: a Firebase config and your user ID. Getting them takes about four steps in the [Firebase console](https://console.firebase.google.com).

1. **Create a project.** The free Spark plan is enough to start.
2. **Turn on the database and sign-in.** Create a Cloud Firestore database in production mode. Under Authentication, enable Email/Password, then add yourself under Users. Copy the **User UID** from that list.
3. **Protect the database.** Until you do this, Brain cannot read or write anything. With Node.js installed:
   ```bash
   git clone https://github.com/anshulsc/brain.git && cd brain
   npm run setup:firebase -- --project your-firebase-project --owner-uid YOUR_USER_UID
   npx firebase-tools login
   npx firebase-tools deploy --only firestore
   ```
4. **Copy the config.** In Project settings, under Your apps, add a Web app and copy the whole `firebaseConfig` block.

Paste the config and your User UID into Brain, choose Connect, and sign in with the email and password from step 2. To connect a different project later, sign out and choose **Use another Firebase project**.

If Apple blocks the app, go to System Settings → Privacy & Security and choose Open Anyway. Release builds have no Apple certificate, so they come without widgets, and macOS may ask for permissions again after an update.

---

## Build the Mac app

You need macOS 13+ and the Xcode Command Line Tools (`xcode-select --install`).

```bash
npm install
npm run dist:mac            # signed with a certificate from your keychain, with widgets
npm run dist:mac:unsigned   # no certificate and no widgets, like the release
npm run smoke:mac           # checks the packaged app (add -- --unconnected without a .env)
```

The app appears in `release/`. With a filled-in `.env` it is tied to that Firebase project. Without one it asks on first launch. For development, `npm run dev:mac:emulator` runs it against a local emulator.

### Supported Local Agent Studio CLIs

Agent Studio auto-detects installed CLIs on your `PATH`:

| CLI | Binary | Notes |
|---|---|---|
| Claude Code | `claude` | Supports streaming JSON, effort levels, and multi-account OAuth profiles |
| Kimi Code | `kimi` | Supports streaming JSON and model selection |
| Gemini CLI | `gemini` | Supports streaming JSON and Google OAuth profiles |
| Antigravity | `agy` | Supports multi-account Keychain vault switching |
| OpenAI Codex | `codex` | Supports streaming JSON and isolated `CODEX_HOME` profiles |
| OpenCode | `opencode` | Supports local & provider models |
