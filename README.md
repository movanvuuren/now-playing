# Now Playing

A stripped-back Obsidian plugin that shows what Windows is playing and lets you control it without leaving your notes. It works with anything that appears in the Windows media controls: Spotify, Amazon Music, Audible, Libby (in the browser), YouTube and so on.

**Windows 10 or 11 only. Desktop only.**

![The Now Playing sidebar view with previous, rewind, play/pause, forward and next controls, and the current track in the status bar](https://raw.githubusercontent.com/movanvuuren/now-playing/main/docs/controls.png)

Control playback from the sidebar view, or straight from the status bar at the bottom: the status bar item shows the current track and a play or pause icon, and clicking it plays or pauses.

## Features

- Sidebar view with source app, title, artist, progress and controls
- Previous, play/pause and next
- Back / forward 15 seconds, shown only for apps that support it
- Click the app name to pick between sources when more than one is open (see below)
- Switches to a player automatically when it starts playing
- Optional artwork: hidden, a small image beside the title, or the cover as the background
- Status bar item with the current track and a play/pause icon. Click it to play or pause without opening the view
- Commands you can bind to hotkeys: *Play / pause*, *Next track*, *Previous track*, *Show Now Playing*

### Switching between players

When more than one media app is open, click the app name at the top of the view to choose which one to show and control. The list shows each player and what it is playing, with a tick on the current one.

![The source menu listing Amazon Music, Spotify and Chrome](https://raw.githubusercontent.com/movanvuuren/now-playing/main/docs/quick_selection.png)

### Artwork

Artwork is optional. Choose hidden, a small image beside the title, or the cover as the background of the view. The button in the corner of the view cycles through the three, and the settings tab lets you pick one and adjust the background dimming and blur. This is the small image style with a Spotify album cover:

![The small image artwork style showing a Spotify album cover beside the title](https://raw.githubusercontent.com/movanvuuren/now-playing/main/docs/cover.png)

Not every app provides artwork. Amazon Music and Libby do not, so the picture is simply not shown for them.

## Settings

- Update speed while playing and when idle, and whether to slow down when the view is hidden
- Status bar: always, only while playing, or never
- Artwork style, background dimming and blur

## How it works

Windows exposes what is playing through its System Media Transport Controls, the same source as the volume flyout and lock screen. Obsidian cannot read these directly, so the plugin starts a small PowerShell script (`bridge.ps1`, embedded in the plugin and written to the plugin folder on load) that reads them and reports back once a second.

- It reads media information (title, artist, artwork, position) and sends play, pause, skip and seek commands to the players.
- It makes **no network requests** and reads no files outside its own folder.
- It runs `powershell.exe -ExecutionPolicy Bypass -File bridge.ps1` as a hidden child process and stops it when the plugin is disabled or Obsidian closes.
- If your organisation blocks PowerShell scripts, the plugin will show nothing.

## Limitations

These come from what each app reports to Windows, not from the plugin.

- Some apps give no artwork, no track length or no seek support (Amazon Music reports none of these), so those parts are hidden.
- Web players in a browser show as "Chrome" or "Edge" unless the plugin recognises the title. Libby is recognised.
- A browser's generic icon is not shown as artwork.
- The 15-second buttons use the app's own rewind and forward step where it has one, so the length may differ.

## Installation

Until it is in the community plugin list, install it manually or with [BRAT](https://github.com/TfTHacker/obsidian42-brat):

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Put them in `<vault>/.obsidian/plugins/now-playing/`.
3. Reload Obsidian and enable **Now Playing** under Community plugins.

## Development

`bridge.ps1` is the source of the PowerShell bridge. After editing it, run `node build.js` to embed it into `main.js`.

## Licence

MIT. See [LICENSE](LICENSE).
