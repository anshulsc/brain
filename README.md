<div align="center">
  <img src="docs/images/icon.png" width="112" alt="">
  <h1>Brain</h1>
  <p><strong>Everything, and how it connects.</strong><br>
  Notes, projects, papers, habits, calendar and AI agents in one graph, on your own database.</p>
  <p>
    <a href="https://github.com/anshulsc/brain/releases/latest"><img src="https://img.shields.io/github/v/release/anshulsc/brain?label=Download%20for%20macOS&color=D97757&style=for-the-badge" alt="Download for macOS"></a>
  </p>
  <p>
    <a href="https://github.com/anshulsc/brain/actions/workflows/ci.yml"><img src="https://github.com/anshulsc/brain/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4A4A46" alt="MIT license"></a>
  </p>
</div>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/garden-light.webp">
  <img src="docs/images/garden-dark.webp" alt="The Garden: each area of life is a tree, and each note is a leaf on it">
</picture>

<p align="center"><sub>The Garden. Each area of life is a tree, the oldest notes near the trunk and this week's on the twigs. All pictures show sample data.</sub></p>

Brain has three ideas. A note, project, task, paper, book, habit or person is a **node**. **Edges** connect them. **Events** record what happened and when. Every screen is another view of that one graph.

It runs as a Mac app, a website and an installable phone app, from one codebase.

## Your week, with the plan behind it

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/calendar-light.webp">
  <img src="docs/images/calendar-dark.webp" alt="A week in the calendar, with events in their own calendar's colour over a faint weekly plan">
</picture>

Apple and Google calendars in their own colours, with your weekly plan faint behind them. Drag a task onto an hour to give it a time. Brain shows you each change and waits for your approval before it writes to a calendar.

## An assistant that asks first

<img src="docs/images/assistant.webp" alt="The assistant answering what needs attention this week">

It reads your graph and suggests edits, which you approve or skip. Use your own Claude, OpenAI or Gemini key. Keys are encrypted with the macOS Keychain and never reach the database.

**Agent Studio** runs the coding agents you already have (Claude Code, Codex, Gemini CLI, Kimi, OpenCode and Antigravity) side by side. Each runs in a macOS sandbox unless you give it full access, with a checkpoint you can restore after every turn.

## On your desktop

<img src="docs/images/widgets.webp" alt="Mac widgets: the day as a 24-hour dial, a month, habits, the garden and a morning card">

Today as a 24-hour dial, Month, Habits, your Garden and a Morning card. Widgets need macOS 14 and a signing certificate, so they come only with an app [you build yourself](docs/getting-started.md#build-the-mac-app).

## Install the Mac app

You need a Mac with Apple silicon, macOS 13 or later, and a free Firebase project to hold your data.

1. Download the `.dmg` from [Releases](https://github.com/anshulsc/brain/releases/latest) and drag Brain to Applications.
2. Open it once. macOS will say it cannot check the app, because it is not signed with a paid Apple certificate. Go to **System Settings → Privacy & Security** and choose **Open Anyway**.
3. Connect your Firebase project when Brain asks. The [setup guide](docs/getting-started.md#use-the-mac-app) takes you through it.

Would you rather not trust an unsigned download? [Build it from source](docs/getting-started.md#build-the-mac-app).

## Try it without an account

With Node.js 22.12 or later, Java, and the [Firebase CLI](https://firebase.google.com/docs/cli):

```bash
git clone https://github.com/anshulsc/brain.git && cd brain
npm install
npm run demo
```

This runs Brain on your computer with sample content and no cloud project. Sign in with `demo` and `password`.

## What runs where

| | Web and phone | Mac |
|---|:---:|:---:|
| Capture, Inbox, Today, Focus, Timeline, Review | ✓ | ✓ |
| Graph, Garden, and a table of everything | ✓ | ✓ |
| Sharing single notes and projects | ✓ | ✓ |
| Markdown and LaTeX | ✓ | ✓ |
| Apple and Google calendars | | ✓ |
| Assistant, voice and local notebook | | ✓ |
| Agent Studio | | ✓ |
| Widgets | | ✓ |

## Your data

Brain has no server of its own and no analytics. Your graph lives in your Firebase project, and [`firestore.rules`](firestore.rules) decides who can read it. The Mac app talks to Firebase and to the AI and calendar services you connect. See [SECURITY.md](SECURITY.md) for the details.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, and `npm run check` runs what CI runs.

[Getting started](docs/getting-started.md) · [Architecture](docs/architecture.md) · [Agent Studio](docs/agent-harness.md) · [Extending Brain](docs/extending.md) · [Shortcuts](docs/shortcuts.md) · [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE). The bundled fonts, Source Serif 4, Inter Tight and JetBrains Mono, are under the [SIL Open Font License 1.1](public/SourceSerif4-OFL.txt).
