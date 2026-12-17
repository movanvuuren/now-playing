# Publishing Now Playing

Repo: <https://github.com/movanvuuren/now-playing>

Commands are PowerShell. Work in the git repo at `C:\dev\now-playing` (outside OneDrive, because syncing a `.git` folder can corrupt it).

## What is automated

| Step | How |
| --- | --- |
| Embed `bridge.ps1` into `main.js` | `node build.js` (run for you by `release.js`) |
| Bump `manifest.json` and `versions.json`, rebuild, commit, tag, push | `node release.js 0.1.1` |
| Check the tag matches the manifest and `main.js` is up to date | GitHub Actions, on every tag |
| Create the GitHub release with `main.js`, `manifest.json`, `styles.css` and generated notes | GitHub Actions, on every tag |

What stays manual: writing code, testing in Obsidian, a screenshot for the README, and the community-list submission (it is a pull request to Obsidian's repo that a human reviews).

## One-off setup

### 1. Push the first commit

The repo at `C:\dev\now-playing` is already initialised with one commit and `origin` set. The GitHub repo is empty, so:

```powershell
cd C:\dev\now-playing
git push -u origin main
```

Git will use your stored GitHub sign-in, or open a browser window the first time.

### 2. Cut the first release

`manifest.json` is already at `0.1.0`, so this just tags and pushes:

```powershell
node release.js 0.1.0
```

Then open <https://github.com/movanvuuren/now-playing/actions> and watch the **Release** run. When it goes green, the release appears under **Releases** with the three files attached. If it fails, the log says why (usually a tag/manifest mismatch).

### 3. Make your vault use the repo copy

So there is one set of files, not two diverging. Close Obsidian first.

```powershell
$plugin = "$HOME\Documents\OneDrive-Personal\OneDrive\Obsidian\SecondBrain\.obsidian\plugins\now-playing"
Copy-Item "$plugin\data.json" C:\dev\now-playing\data.json   # keeps your settings (git-ignored)
Rename-Item $plugin "$plugin-old"
New-Item -ItemType Junction -Path $plugin -Target C:\dev\now-playing
```

Start Obsidian and check the plugin still loads, then delete the `now-playing-old` folder.

### 4. Test a clean install

On a spare vault, install the **BRAT** community plugin, choose *Add beta plugin* and enter `movanvuuren/now-playing`. Check that the view, controls and settings work and that `bridge.ps1` is created in the plugin folder. If you can, try a second PC, ideally a locked-down work laptop where PowerShell policies may block the bridge.

## Every later release

1. Make and test your changes (edit `bridge.ps1` as the source of the script; `release.js` rebuilds `main.js`).
2. Commit them.
3. Run:

   ```powershell
   node release.js 0.1.1
   ```

   It refuses to run if there are uncommitted changes, the tag exists, or you are not on `main`. Add `--no-push` to prepare the commit and tag locally and push yourself.

Versioning: patch (`0.1.1`) for fixes, minor (`0.2.0`) for features. Tags have **no `v` prefix**, and must equal the `manifest.json` version or Obsidian will not find the release.

## Submit to the community plugin list (optional)

BRAT users can already install from your repo. The official list adds discoverability but involves a review that can take weeks.

1. Read Obsidian's [plugin guidelines](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines) and [submission requirements](https://docs.obsidian.md/Plugins/Releasing/Submission+requirements+for+plugins).
2. Search [community-plugins.json](https://github.com/obsidianmd/obsidian-releases/blob/master/community-plugins.json) for "Now Playing" clashes. The display `name` can change later; the `id` (`now-playing`) cannot.
3. Fork `obsidianmd/obsidian-releases` and add this to the end of `community-plugins.json`. The `description` must match `manifest.json` exactly, or the bot rejects the entry:

   ```json
   {
     "id": "now-playing",
     "name": "Now Playing",
     "author": "Mo van Vuuren",
     "description": "Stripped-back Windows media controls: shows what Spotify, Audible, Libby, Amazon Music etc. are playing, with previous, play/pause and next.",
     "repo": "movanvuuren/now-playing"
   }
   ```

4. Open a pull request. A bot checks the entry, then a person reviews the plugin. Expect questions about the PowerShell child process; the README explains that it reads media info only and makes no network calls.
5. Answer review comments by pushing fixes and cutting a **new release** with `release.js`. Never move an existing tag.

## Notes

- Obsidian's installer only downloads `main.js`, `manifest.json` and `styles.css`. That is why `bridge.ps1` is embedded in `main.js` and written to the plugin folder on load.
- `data.json` holds personal settings and is git-ignored.
- Line endings are forced to LF (`.gitattributes`, and `build.js` normalises the embedded script) so the build produces identical output on Windows and on GitHub's Linux runner.
- The GitHub CLI (`gh`) is not installed here and is not needed. If you want it: `winget install GitHub.cli`.
