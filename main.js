const { Plugin, ItemView, Menu, PluginSettingTab, Setting, setIcon } = require("obsidian");
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

// The PowerShell bridge is embedded here so the plugin is just main.js, manifest.json and styles.css.
// bridge.ps1 is the source: run `node build.js` after editing it to refresh this block.
// <bridge>
const BRIDGE_SCRIPT = "# Bridge between Windows media controls (SMTC) and the Now Playing plugin.\n# Prints one JSON line per second describing every media session.\n# Reads commands from stdin: \"toggle|next|prev <sessionId>\". Exits when stdin closes.\n\n$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false\n\nAdd-Type -AssemblyName System.Runtime.WindowsRuntime\n$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]\n\n$asTaskOp = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {\n    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and\n    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'\n})[0]\n$asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {\n    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and\n    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'\n})[0]\n\n$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]\n$asStreamForRead = ([System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {\n    $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 -and\n    $_.GetParameters()[0].ParameterType.Name -eq 'IInputStream'\n})[0]\n# Generic app icons that browsers offer when a web app (e.g. Libby) sets no cover art.\n$genericArt = @('13fd0b9dd91dfadb672ae56ac69a398d6d637e50030965ce278a76c9c0a2d5cd')\n$artSent = @{}      # session id -> key of the track whose art was sent\n$artTries = @{}     # session id|key -> attempts\n\nfunction Get-Art($s, $props, $key) {\n    if ($artSent[$s.SourceAppUserModelId] -eq $key) { return }\n    $tryKey = $s.SourceAppUserModelId + '|' + $key\n    if ($artTries[$tryKey] -ge 5) { return }\n    $artTries[$tryKey] = 1 + [int]$artTries[$tryKey]\n    if (-not $props.Thumbnail) { return }\n    $stream = Wait-Op ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])\n    if (-not $stream -or $stream.Size -eq 0 -or $stream.Size -gt 3000000) { return }\n    $ms = New-Object System.IO.MemoryStream\n    $net = $asStreamForRead.Invoke($null, @($stream))\n    $net.CopyTo($ms)\n    $artSent[$s.SourceAppUserModelId] = $key\n    $hash = ([System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($ms.ToArray())) -replace '-', '').ToLower()\n    if ($genericArt -contains $hash) { $net.Dispose(); return }\n    $msg = [pscustomobject]@{ art = [pscustomobject]@{ id = $s.SourceAppUserModelId; key = $key; mime = $(if ($stream.ContentType) { $stream.ContentType } else { 'image/png' }); data = [Convert]::ToBase64String($ms.ToArray()) } }\n    [Console]::Out.WriteLine(($msg | ConvertTo-Json -Compress -Depth 4))\n    $net.Dispose()\n}\n\nfunction Wait-Op($op, $type) {\n    $task = $asTaskOp.MakeGenericMethod($type).Invoke($null, @($op))\n    $null = $task.Wait(5000)\n    $task.Result\n}\n\n$manager = Wait-Op ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])\n\n# Read stdin on a background runspace so the poll loop never blocks.\n$queue = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()\n$rs = [runspacefactory]::CreateRunspace()\n$rs.Open()\n$rs.SessionStateProxy.SetVariable('queue', $queue)\n$reader = [powershell]::Create()\n$reader.Runspace = $rs\n$null = $reader.AddScript({\n    while ($null -ne ($line = [Console]::In.ReadLine())) { $queue.Enqueue($line) }\n    $queue.Enqueue('quit')\n})\n$null = $reader.BeginInvoke()\n\nfunction Find-Session($id) {\n    foreach ($s in $manager.GetSessions()) { if ($s.SourceAppUserModelId -eq $id) { return $s } }\n}\n\n# Prefer the app's own rewind / fast-forward (usually 15 or 30s); otherwise seek by seconds.\nfunction Move-Position($session, $secs) {\n    $c = $session.GetPlaybackInfo().Controls\n    if ($secs -lt 0 -and $c.IsRewindEnabled) { return $session.TryRewindAsync() }\n    if ($secs -gt 0 -and $c.IsFastForwardEnabled) { return $session.TryFastForwardAsync() }\n    if ($c.IsPlaybackPositionEnabled) {\n        $tl = $session.GetTimelineProperties()\n        $t = [math]::Max($tl.StartTime.TotalSeconds, [math]::Min($tl.EndTime.TotalSeconds, $tl.Position.TotalSeconds + $secs))\n        return $session.TryChangePlaybackPositionAsync([long]($t * 10000000))\n    }\n}\n\n$interval = 1000\n\nfunction Send-Command($line) {\n    $parts = $line -split ' ', 2\n    if ($parts.Count -lt 2) { return }\n    if ($parts[0] -eq 'interval') { $script:interval = [math]::Max(250, [int]$parts[1]); return }\n    $session = Find-Session $parts[1]\n    if (-not $session) { return }\n    $op = switch ($parts[0]) {\n        'toggle' { $session.TryTogglePlayPauseAsync() }\n        'next'   { $session.TrySkipNextAsync() }\n        'prev'   { $session.TrySkipPreviousAsync() }\n        'back'   { Move-Position $session -15 }\n        'fwd'    { Move-Position $session 15 }\n    }\n    if ($op) { $null = Wait-Op $op ([bool]) }\n}\n\nwhile ($true) {\n    $cmd = $null\n    $acted = $false\n    while ($queue.TryDequeue([ref]$cmd)) {\n        if ($cmd -eq 'quit') { exit 0 }\n        try { Send-Command $cmd } catch { }\n        if (-not $cmd.StartsWith('interval')) { $acted = $true }\n    }\n    if ($acted) { Start-Sleep -Milliseconds 300 }  # let the app update before reading back\n\n    $current = $manager.GetCurrentSession()\n    $currentId = if ($current) { $current.SourceAppUserModelId } else { $null }\n    $list = @()\n    try {\n        foreach ($s in $manager.GetSessions()) {\n            $props = Wait-Op ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])\n            $info = $s.GetPlaybackInfo()\n            $tl = $s.GetTimelineProperties()\n            $artKey = \"$($props.Title)|$($props.Artist)\"\n            try { Get-Art $s $props $artKey } catch { }\n            $list += [pscustomobject]@{\n                artKey  = $artKey\n                id      = $s.SourceAppUserModelId\n                title   = $props.Title\n                artist  = $props.Artist\n                album   = $props.AlbumTitle\n                status  = [int]$info.PlaybackStatus\n                canPrev = [bool]$info.Controls.IsPreviousEnabled\n                canNext = [bool]$info.Controls.IsNextEnabled\n                canBack = [bool]($info.Controls.IsRewindEnabled -or $info.Controls.IsPlaybackPositionEnabled)\n                canFwd  = [bool]($info.Controls.IsFastForwardEnabled -or $info.Controls.IsPlaybackPositionEnabled)\n                pos     = [math]::Round($tl.Position.TotalSeconds)\n                dur     = [math]::Round($tl.EndTime.TotalSeconds - $tl.StartTime.TotalSeconds)\n            }\n        }\n    } catch { }\n\n    $json = [pscustomobject]@{ current = $currentId; sessions = $list } | ConvertTo-Json -Compress -Depth 4\n    [Console]::Out.WriteLine($json)\n    [Console]::Out.Flush()\n    # Sleep in short slices so commands and interval changes are handled promptly.\n    $waited = 0\n    while ($waited -lt $interval -and $queue.IsEmpty) { Start-Sleep -Milliseconds 100; $waited += 100 }\n}\n";
// </bridge>

const VIEW_TYPE = "now-playing-view";
const PLAYING = 4;

// Friendly names for known app ids; anything else is tidied from the id itself.
const APP_NAMES = [
  [/spotify/i, "Spotify"],
  [/audible/i, "Audible"],
  [/amazonmusic|amazon.*music/i, "Amazon Music"],
  [/libby|overdrive/i, "Libby"],
  [/msedge|edge/i, "Edge"],
  [/chrome/i, "Chrome"],
  [/firefox/i, "Firefox"],
];

function appName(id) {
  for (const [re, name] of APP_NAMES) if (re.test(id)) return name;
  return id.split("!").pop().replace(/\.exe$/i, "").split(".").pop();
}

// Libby's web player sets titles like "Libby - Open: Book Title" in Chrome.
function tidy(s) {
  const m = /^Libby\s*[-–]\s*(?:\w+:\s*)?(.*)$/i.exec(s.title || "");
  if (m) return { source: "Libby", title: m[1] || s.title };
  return { source: appName(s.id), title: s.title };
}

function fmt(sec) {
  if (!sec || sec < 0) return "0:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

module.exports = class NowPlayingPlugin extends Plugin {
  async onload() {
    this.state = { current: null, sessions: [] };
    this.pinned = null; // session id chosen by the user via the source button
    this.listeners = new Set();
    this.art = {}; // session id -> { key, src }
    this.settings = Object.assign(
      { artStyle: null, showArt: false, artDim: 70, artBlur: 0, statusBar: null, showStatusBar: true, fastMs: 1000, slowMs: 5000, slowWhenHidden: true },
      await this.loadData()
    );
    if (!this.settings.statusBar) this.settings.statusBar = this.settings.showStatusBar === false ? "never" : "always";
    if (!this.settings.artStyle) this.settings.artStyle = this.settings.showArt ? "background" : "off";
    this.addSettingTab(new NowPlayingSettings(this.app, this));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.updateInterval()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.updateInterval()));

    this.registerView(VIEW_TYPE, (leaf) => new NowPlayingView(leaf, this));
    this.addRibbonIcon("music", "Now Playing", () => this.activateView());

    this.addCommand({ id: "play-pause", name: "Play / pause", callback: () => this.send("toggle") });
    this.addCommand({ id: "next", name: "Next track", callback: () => this.send("next") });
    this.addCommand({ id: "previous", name: "Previous track", callback: () => this.send("prev") });
    this.addCommand({ id: "show", name: "Show Now Playing", callback: () => this.activateView() });

    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("np-status");
    this.statusEl.addEventListener("click", () => this.send("toggle"));

    this.startBridge();
    this.app.workspace.onLayoutReady(() => this.render());
  }

  onunload() {
    this.stopBridge();
  }

  // ---- bridge --------------------------------------------------------

  startBridge() {
    const script = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "bridge.ps1");
    try {
      if (fs.existsSync(script) && fs.readFileSync(script, "utf8") === BRIDGE_SCRIPT) {
        // already current
      } else {
        fs.writeFileSync(script, BRIDGE_SCRIPT, "utf8");
      }
    } catch (e) {
      console.error("[now-playing] could not write bridge script", e);
    }
    const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    this.sentInterval = null;
    this.proc = spawn(exe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.art) {
            this.art[msg.art.id] = { key: msg.art.key, src: `data:${msg.art.mime || "image/jpeg"};base64,${msg.art.data}` };
            this.render();
          } else {
            this.autoSwitch(msg);
            this.state = msg;
            this.render();
            this.updateInterval();
          }
        } catch (e) {
          /* ignore a partial or malformed line */
        }
      }
    });
    this.proc.stderr.on("data", (d) => console.warn("[now-playing]", String(d)));
    this.proc.on("exit", () => {
      if (this.proc && !this.stopping) {
        this.proc = null;
        this.state = { current: null, sessions: [] };
        this.render();
        // Restart after a pause if the bridge died unexpectedly.
        this.restartTimer = window.setTimeout(() => this.startBridge(), 5000);
      }
    });
  }

  stopBridge() {
    this.stopping = true;
    window.clearTimeout(this.restartTimer);
    if (this.proc) {
      try { this.proc.stdin.end(); } catch (e) {}
      try { this.proc.kill(); } catch (e) {}
      this.proc = null;
    }
  }

  viewVisible() {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE).some((l) => l.view.containerEl.isShown());
  }

  // Poll quickly only while something is playing and (optionally) the view is on screen.
  updateInterval() {
    if (!this.proc) return;
    const playing = (this.state.sessions || []).some((s) => s.status === PLAYING);
    const slow = !playing || (this.settings.slowWhenHidden && !this.viewVisible() && this.settings.statusBar === "never");
    const ms = slow ? this.settings.slowMs : this.settings.fastMs;
    if (ms === this.sentInterval) return;
    this.sentInterval = ms;
    try { this.proc.stdin.write(`interval ${ms}\n`); } catch (e) {}
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.sentInterval = null;
    this.updateInterval();
    this.render();
  }

  send(cmd) {
    const s = this.active();
    if (!s || !this.proc) return;
    try { this.proc.stdin.write(`${cmd} ${s.id}\n`); } catch (e) {}
  }

  // When a player starts playing, make it the one shown.
  autoSwitch(next) {
    const before = {};
    for (const s of this.state.sessions || []) before[s.id] = s.status;
    if (!Object.keys(before).length) return;
    for (const s of next.sessions || []) {
      if (s.status === PLAYING && before[s.id] !== PLAYING) this.pinned = s.id;
    }
  }

  artFor(s) {
    const a = s && this.art[s.id];
    return a && a.key === s.artKey ? a.src : null;
  }

  async toggleArt() {
    const order = ["off", "thumbnail", "background"];
    this.settings.artStyle = order[(order.indexOf(this.settings.artStyle) + 1) % order.length];
    await this.saveSettings();
  }

  // ---- session choice -------------------------------------------------

  active() {
    const list = this.state.sessions || [];
    if (!list.length) return null;
    const pinned = list.find((s) => s.id === this.pinned);
    if (pinned) return pinned;
    this.pinned = null;
    return (
      list.find((s) => s.status === PLAYING) ||
      list.find((s) => s.id === this.state.current) ||
      list[0]
    );
  }

  pickSource(evt) {
    const list = this.state.sessions || [];
    if (list.length < 2) return;
    const cur = (this.active() || {}).id;
    const menu = new Menu();
    for (const s of list) {
      const t = tidy(s);
      const label = `${t.source}${t.title ? " — " + t.title : ""}`;
      menu.addItem((it) =>
        it.setTitle(label).setChecked(s.id === cur).setIcon(s.status === PLAYING ? "play" : "pause")
          .onClick(() => { this.pinned = s.id; this.render(); })
      );
    }
    menu.showAtMouseEvent(evt);
  }

  // ---- rendering ------------------------------------------------------

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  render() {
    const s = this.active();
    const mode = this.settings.statusBar;
    const playing = !!s && s.status === PLAYING;
    const visible = !!s && (mode === "always" || (mode === "playing" && playing));
    this.statusEl.style.display = visible ? "" : "none";
    if (visible) {
      // Same icon set as the view, so play and pause match.
      const text = [tidy(s).title, s.artist].filter(Boolean).join(" · ");
      this.statusEl.empty();
      setIcon(this.statusEl.createSpan({ cls: "np-status-icon" }), playing ? "pause" : "play");
      this.statusEl.createSpan({ text: text.length > 50 ? text.slice(0, 49) + "…" : text });
      this.statusEl.setAttr("title", `${appName(s.id)} — click to play/pause`);
    }
    for (const fn of this.listeners) fn();
  }
};

class NowPlayingView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "Now Playing"; }
  getIcon() { return "music"; }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("np-view");
    this.bgEl = root.createDiv({ cls: "np-bg" });

    this.sourceEl = root.createEl("button", { cls: "np-source clickable-icon" });
    this.sourceEl.addEventListener("click", (e) => this.plugin.pickSource(e));
    this.artBtn = root.createEl("button", { cls: "np-art-toggle clickable-icon", attr: { "aria-label": "Show / hide artwork" } });
    this.artBtn.addEventListener("click", () => this.plugin.toggleArt());
    const head = root.createDiv({ cls: "np-head" });
    const text = head.createDiv({ cls: "np-text" });
    this.titleEl = text.createDiv({ cls: "np-title" });
    this.artistEl = text.createDiv({ cls: "np-artist" });
    this.thumbEl = head.createEl("img", { cls: "np-thumb" });

    const bar = this.barEl = root.createDiv({ cls: "np-bar" });
    this.fillEl = bar.createDiv({ cls: "np-fill" });
    const times = this.timesEl = root.createDiv({ cls: "np-times" });
    this.posEl = times.createSpan();
    this.durEl = times.createSpan();

    const controls = root.createDiv({ cls: "np-controls" });
    this.prevBtn = this.button(controls, "skip-back", "Previous", "prev");
    this.backBtn = this.button(controls, "rotate-ccw", "Back 15 seconds", "back");
    this.playBtn = this.button(controls, "play", "Play / pause", "toggle");
    this.fwdBtn = this.button(controls, "rotate-cw", "Forward 15 seconds", "fwd");
    this.nextBtn = this.button(controls, "skip-forward", "Next", "next");

    this.emptyEl = root.createDiv({ cls: "np-empty", text: "Nothing is playing" });

    this.update = () => this.refresh();
    this.plugin.listeners.add(this.update);
    this.refresh();
  }

  async onClose() {
    this.plugin.listeners.delete(this.update);
  }

  button(parent, icon, label, cmd) {
    const b = parent.createEl("button", { cls: "np-btn clickable-icon", attr: { "aria-label": label } });
    setIcon(b, icon);
    b.addEventListener("click", () => this.plugin.send(cmd));
    return b;
  }

  refresh() {
    const s = this.plugin.active();
    const root = this.contentEl;
    root.toggleClass("np-idle", !s);
    if (!s) return;

    const many = this.plugin.state.sessions.length > 1;
    const t = tidy(s);
    this.sourceEl.setText(t.source + (many ? "  ⇄" : ""));
    this.sourceEl.disabled = !many;
    const style = this.plugin.settings.artStyle;
    const src = this.plugin.artFor(s);
    setIcon(this.artBtn, { off: "image", thumbnail: "square", background: "layers" }[style]);
    this.artBtn.setAttr("aria-label", `Artwork: ${style} (click to change)`);
    this.artBtn.toggleClass("np-hidden", !src && style === "off");
    const bg = style === "background" && src;
    this.thumbEl.toggleClass("np-hidden", !(style === "thumbnail" && src));
    if (src) this.thumbEl.src = src;
    this.bgEl.toggleClass("np-hidden", !bg);
    if (bg) {
      this.bgEl.style.backgroundImage = `url(${src})`;
      this.bgEl.style.filter = `blur(${this.plugin.settings.artBlur}px)`;
      this.bgEl.style.setProperty("--np-dim", String(this.plugin.settings.artDim / 100));
    }
    this.titleEl.setText(t.title || "Unknown");
    this.artistEl.setText([s.artist, s.album].filter(Boolean).join(" — "));

    const pct = s.dur > 0 ? Math.min(100, (s.pos / s.dur) * 100) : 0;
    this.barEl.toggleClass("np-hidden", !(s.dur > 0));
    this.timesEl.toggleClass("np-hidden", !(s.dur > 0));
    this.fillEl.style.width = pct + "%";
    this.posEl.setText(s.dur > 0 ? fmt(s.pos) : "");
    this.durEl.setText(s.dur > 0 ? fmt(s.dur) : "");

    setIcon(this.playBtn, s.status === PLAYING ? "pause" : "play");
    this.prevBtn.disabled = !s.canPrev;
    this.nextBtn.disabled = !s.canNext;
    this.backBtn.toggleClass("np-hidden", !s.canBack);
    this.fwdBtn.toggleClass("np-hidden", !s.canFwd);
  }
}

class NowPlayingSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    const st = this.plugin.settings;
    containerEl.empty();

    const secs = (ms) => String(ms);
    const speeds = (opts) => Object.fromEntries(opts.map((ms) => [secs(ms), `${ms / 1000} s`]));

    new Setting(containerEl).setName("Updating").setHeading();
    new Setting(containerEl)
      .setName("Update speed while playing")
      .setDesc("How often to check the player. Faster is smoother but uses a little more CPU.")
      .addDropdown((d) => d.addOptions(speeds([500, 1000, 2000])).setValue(secs(st.fastMs))
        .onChange(async (v) => { st.fastMs = Number(v); await this.plugin.saveSettings(); }));
    new Setting(containerEl)
      .setName("Update speed when idle")
      .setDesc("Used when nothing is playing. A new player is noticed within this time.")
      .addDropdown((d) => d.addOptions(speeds([2000, 5000, 10000])).setValue(secs(st.slowMs))
        .onChange(async (v) => { st.slowMs = Number(v); await this.plugin.saveSettings(); }));
    new Setting(containerEl)
      .setName("Slow down when hidden")
      .setDesc("Use the idle speed while the Now Playing view is closed and the status bar is set to Never.")
      .addToggle((t) => t.setValue(st.slowWhenHidden)
        .onChange(async (v) => { st.slowWhenHidden = v; await this.plugin.saveSettings(); }));

    new Setting(containerEl).setName("Display").setHeading();
    new Setting(containerEl)
      .setName("Status bar")
      .setDesc("Show the current track in the status bar. Click it to play or pause.")
      .addDropdown((d) => d.addOptions({ always: "Always", playing: "Only while playing", never: "Never" })
        .setValue(st.statusBar)
        .onChange(async (v) => { st.statusBar = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl)
      .setName("Artwork")
      .setDesc("Hidden, a small image beside the title, or the cover as the background. The button in the view cycles through these.")
      .addDropdown((d) => d.addOptions({ off: "Hidden", thumbnail: "Small image", background: "Background" })
        .setValue(st.artStyle)
        .onChange(async (v) => { st.artStyle = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl)
      .setName("Background dimming")
      .setDesc("Only for the background style. Higher is darker, which makes text and controls easier to see.")
      .addSlider((sl) => sl.setLimits(0, 95, 5).setValue(st.artDim).setDynamicTooltip()
        .onChange(async (v) => { st.artDim = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl)
      .setName("Background blur")
      .addSlider((sl) => sl.setLimits(0, 20, 1).setValue(st.artBlur).setDynamicTooltip()
        .onChange(async (v) => { st.artBlur = v; await this.plugin.saveSettings(); }));
  }
}
