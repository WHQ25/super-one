# window.superone.host — System, Clipboard & Files (v2)

Frontend-side. Available on `window.superone.host` inside mini-app WebViews.

Host actions run on the controller client so consent dialogs (external links, clipboard read/write), toasts, save dialogs, and local file reveal execute cleanly for both local and remote environments.

Check `window.superone.capabilities` when mixing local and remote behaviors:

- `capabilities.isLocal`: `true` on local desktop environments.
- `capabilities.revealInFolder`: `true` only on local desktop environments.
- `capabilities.downloadFile`: supported across local and remote environments via chunked `miniapp.readAllowedFile`.

## host.toast

```js
await window.superone.host.toast('Sync finished', 'success')
await window.superone.host.toast('Something went wrong', 'error')
await window.superone.host.toast('Be careful', 'warning')
await window.superone.host.toast('FYI')
```

## host.openExternal

Opens an `http(s)` URL in the system browser after showing a confirm dialog.

```js
await window.superone.host.openExternal('https://docs.example.com')
```

## host.clipboard

```js
await window.superone.host.clipboard.write('Hello, world!')
const text = await window.superone.host.clipboard.read()
```

## host.revealInFolder

Local desktop only. Reveals an absolute path inside the app's allowed scope.

```js
if (window.superone.capabilities.revealInFolder) {
  await window.superone.host.revealInFolder(rootPath)
}
```

## host.downloadFile

Streams an allowed file from the owning node (local or remote) through a native Save dialog.

```js
await window.superone.host.downloadFile(reportPath)
```
