# Install floating-video-controls (for agents)

You are installing a userscript that replaces Chromium's built-in video controls with a small, movable bar. It needs a Chromium browser, version 125 or later. It doesn't work in Firefox or Safari.

Pick the first route that fits. If the user has several browsers and hasn't said which one, ask.

## 1. Ardia

Use this if the user's browser is Ardia and `ardia` is on the PATH. It needs no clicks from the user.

```sh
dir=$(mktemp -d)
curl -fsSL -o "$dir/floating-video-controls.user.js" https://raw.githubusercontent.com/Neel2107/floating-video-controls/main/dist/floating-video-controls.user.js
ardia scripts install "$dir/floating-video-controls.user.js"
ardia scripts list
```

It's installed when the list shows `floating-video-controls`. To update, run the same commands again. To remove it, run `ardia scripts uninstall floating-video-controls`.

## 2. A userscript manager

Use this if the user has Violentmonkey or Tampermonkey, or is happy to add one. It updates itself.

1. Open this link in the user's browser: <https://raw.githubusercontent.com/Neel2107/floating-video-controls/main/dist/floating-video-controls.user.js>
2. Ask the user to press **Install** (or **Confirm installation**) on the page that opens.
3. If the bar doesn't appear in Chrome, ask them to open the manager's details in `chrome://extensions` and turn on **Allow User Scripts**.

## 3. An unpacked extension

Use this if the user doesn't want a userscript manager. The browser loads the extension from this folder, so it has to stay there.

```sh
dir="$HOME/floating-video-controls"
base=https://raw.githubusercontent.com/Neel2107/floating-video-controls/main/dist
mkdir -p "$dir"
curl -fsSL -o "$dir/manifest.json" "$base/manifest.json"
curl -fsSL -o "$dir/floating-video-controls.user.js" "$base/floating-video-controls.user.js"
```

Then ask the user to:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and pick the folder. Give them its full path.

To update, run the commands again and ask the user to press the reload button on the extension's card.

## Rules

- Installing an extension or userscript is the user's to confirm. Don't edit browser profile files, set browser policies or turn off security settings to get around it.
- Use one route only. Two copies would run at the same time.

## Finish

Ask the user to reload a page with a video, such as a GitHub pull request with a screen recording. A small dark bar should replace the browser's controls. Then tell them:

- Drag the bar anywhere, or push it past a side to fold it into a button.
- Hold the picture to fast-forward.
- Double-click the time to put the bar back.
