# Floating video controls

Chromium draws its video controls, and a dark gradient, over the bottom of the picture. This replaces them with a small glass bar you can move out of the way.

![The bar being dragged, seeking, fast-forwarding, docking to the side and tucking away](docs/demo.gif)

It works on every site that uses the browser's own player, such as videos in GitHub issues and pull requests. Sites with their own player, like YouTube, are left alone.

## Install

You need Chrome, Edge, Brave, Arc or another Chromium browser, version 125 or later. Firefox and Safari aren't supported.

### With a userscript manager

1. Install [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/).
2. Open **[floating-video-controls.user.js](https://raw.githubusercontent.com/Neel2107/floating-video-controls/main/dist/floating-video-controls.user.js)** and confirm the install.
3. Reload any page with a video.

If nothing happens in Chrome, open the manager's page in `chrome://extensions` and turn on **Allow User Scripts**. Updates arrive through the manager.

### As an extension

1. [Download this repository](https://github.com/Neel2107/floating-video-controls/archive/refs/heads/main.zip) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and pick the `dist` folder.

Keep the folder where it is, because the browser loads the extension from there. This way doesn't update itself.

### In Ardia

```sh
git clone https://github.com/Neel2107/floating-video-controls
ardia scripts install floating-video-controls/floating-video-controls.user.ts
```

## Use

| To | Do this |
| --- | --- |
| Move the bar | Drag it from anywhere except the sliders, or throw it. Rest on play/pause and it turns into a drag handle. |
| Fold it into a small button | Push it past the left or right edge. Drag it back out to open it. |
| Put it back | Double-click the time. |
| Seek | Drag the timeline, which grows to fill the bar. |
| Fast-forward | Press and hold the picture. Slide right to go from 2× to 4×. |
| Download the video | Right-click it and choose **Save Video As**. |

While a video plays, the bar tucks into a thin progress line when your pointer is still, and disappears when it leaves. The bar's position is remembered for each site.

## Privacy

It makes no network requests and collects nothing. The only thing it stores is the bar's position, in the site's own local storage.

## Develop

```sh
npm install
npm run typecheck
npm run build
```

Everything is in `floating-video-controls.user.ts`. The build writes `dist/`, which is committed because the install links point at it. Raise `@version` with each release, or userscript managers won't pick up the update.

## Credits

The bar's glide uses the spring from [Blood](https://github.com/anomalyco/blood), used under its [MIT license](THIRD_PARTY_NOTICES).

## License

[MIT](LICENSE)
