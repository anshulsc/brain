# Keyboard Shortcuts

Every shortcut below works globally unless focus is inside a text input, textarea, or select element.

## Global

| Key | Action |
|---|---|
| `⌘K` / `Ctrl-K` | Command palette — jump to nodes, destinations, and actions |
| `⌘J` / `Ctrl-J` | Toggle the macOS assistant workspace |
| `/` | Open search directly |
| `C` | Quick capture to Inbox |
| `N` | Create a new node |
| `?` | Toggle the in-app keyboard shortcut map |
| `Esc` | Close the topmost overlay, panel, or dialog |

The in-app `?` overlay and the `G` chord table below derive directly from [`src/app/featureRegistry.ts`](../src/app/featureRegistry.ts) and [`src/core/utils/keymap.ts`](../src/core/utils/keymap.ts), and `keymap.test.ts` verifies that this document stays in sync.

## Native macOS Menu

| Key | Action |
|---|---|
| `⌘⇧C` | Capture from anywhere in the app |
| `⌘N` | New node |
| `⌘,` | Open Settings |
| `⌘K` | Command palette |
| `⌘J` | Show or hide the assistant workspace |
| `⌘/` | Show the keyboard map |
| `⌘1` … `⌘9` | Go menu destinations |
| `⌘[` / `⌘]` | Navigate back / forward |
| `⌃⌥C` | System-wide quick capture |
| `⌃⌥J` | System-wide hands-free voice orb toggle |

## Go To (`G` then letter)

| Chord | Destination |
|---|---|
| `G` `T` | Today |
| `G` `M` | Morning cards |
| `G` `G` | Graph |
| `G` `D` | Garden |
| `G` `E` | Everything |
| `G` `F` | Focus modes |
| `G` `I` | Inbox |
| `G` `A` | Applications |
| `G` `P` | People & Outreach |
| `G` `R` | To read |
| `G` `W` | The week |
| `G` `L` | Timeline |
| `G` `C` | Calendar (macOS) |
| `G` `O` | Agent Studio (macOS) |
| `G` `V` | Review |
| `G` `S` | Shared |

## Agent Studio IDE (macOS)

| Key | Action |
|---|---|
| `⌘P` | Quick open file (`path:line`) or switch to Universal AI Session Vault (`Files \| Vault`) |
| `⌘T` | New agent session tab |
| `⌘E` | Focus Workspace File Explorer |
| `⌘D` | Split view right / merge split |
| `⌘W` | Close active unpinned tab |
| `⌘S` | Save open file (triggers TypeScript LSP diagnostics check) |
| `⌘F` / `⌘G` | Find & Replace / Go to line in editor |
| `⌘B` | Toggle left Sessions / Explorer sidebar |
| `⌘L` | Toggle right Inspector sidebar (Changes / Debug / Flow / Terminal) |
| `⌘⇧]` / `⌘⇧[` | Next / previous IDE tab |

## Inside Lists, Grids & Canvases

| Key | Context | Action |
|---|---|---|
| `↑` `↓` `↵` | Palette / lists | Move cursor and open item |
| `⌘↵` | Capture / Node editor | Save and commit |
| `Space` | Lists / Grid | Open detail panel / select row for bulk edit |
| Click / Double-click / Drag | Graph & Garden | Focus neighborhood / open node / pin or pan |
