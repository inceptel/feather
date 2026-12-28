# Live replies

A local HTML page or video can run in an assistant reply. Select **Open here** or **Review here** beside a file link. The file link itself still opens the usual viewer. One preview runs at a time in each conversation.

**Pin** keeps the page above the messages on a phone and beside them in a wide conversation. **Expand** fills the chat area. **Shrink** or Escape returns to the previous view. Pinning, expanding and receiving a new message keep the same running page. Closing, replacing it, leaving the conversation or reloading the browser can end that session. An unsent film frame is stored with the draft.

## Try Mooncourt

| Before the first serve | After a miss and a new title file |
| --- | --- |
| ![The History arrow beside Attach in the composer](./examples/mooncourt-serve.png) | ![The same arrow above Send, the updated title and a score of 0 to 1](./examples/mooncourt-point.png) |

With this checkout as the chat’s working directory, ask for a reply containing the following Markdown link. The assistant should return it as a link outside a code block.

```markdown
[Mooncourt](./docs/examples/mooncourt.html#live)
```

1. Select **Open here** to start the game. Turn on **Chat effects**. Select **Serve** and leave the lower paddle still. When Orbit scores, the **Sent message history** button moves. Try it, close the history and select **Undo**.
2. Turn on **Share new files**. Attach a plain text file in chat. Its first line becomes the title immediately, before you send anything. The score stays the same. An image changes the court background.
3. Edit [mooncourt.live.json](./examples/mooncourt.live.json) while the game is open. Replace `move-history` with `pulse-attach`, wait a moment and miss another serve. Now the attachment button lights up.

The [game](./examples/mooncourt.html) draws its own scoreboard. The rule watches the score element named `cpu`. Feather handles the effect on its own controls.

## Reviewing video

In a reply, **Frame on pause** starts on. In the regular file viewer it starts off. Play a local film, then pause or scrub while paused. The composer shows one removable JPEG with the playback time and film name. Tap the camera for a manual capture. The next capture from that film replaces its previous unsent frame. Other attachments and any typed note stay put.

Sending the draft includes the film path, playback time in hours, minutes, seconds and milliseconds, and the JPEG. A pause alone never sends a message. The time is the browser's playback position. The review image is limited to 1920 pixels on the long side. Use the source film when you need an exact editing frame number.

## Starting a page from an assistant reply

Put the self-contained page in the chat project. Use a Markdown file link in a completed assistant reply. Add `#live` for companion-file watching after opening the page.

```markdown
[Try the counter](./counter.html#live)
```

The first marked local video in the latest reply can open automatically if the chat is visible and no other preview is running. Marked HTML pages (`#live`) require clicking **Open here** to start (and keep live companion-file watching once opened). Earlier messages keep their manual controls. Code examples, user text, tool output and remote links do not launch previews.

The inline viewer accepts HTML up to 2 MiB. It runs scripts in an opaque sandbox with a restrictive content security policy. Use inline scripts and styles and embedded media. For a page that needs neighboring assets, external libraries or network requests, use the standard file link. Treat a page as code and share files only with pages you trust.

## Changing a connection while the page runs

Start with an ordinary HTML counter. Save this as `counter.html`.

```html
<button id="total" onclick="this.textContent=Number(this.textContent)+1">0</button>
```

Open the marked link above. At any time, create or update `counter.live.json` beside the page.

```json
{"increases":{"total":"move-history"}}
```

Enable **Chat effects**. Each increase in the numeric text of the element with ID `total` moves the existing Sent message history button. It remains usable. **Undo** puts it back. Change the action to `pulse-attach` and the next increase can highlight the attachment button instead. The counter keeps its value.

A marked page in the project checks its own sibling file while visible, normally once per second or roughly every 2.5 seconds if missing. The file can appear after the page opens. A page opened manually can start the same check with `window.feather?.watch()` or a data subscription. The browser applies events locally as they happen. No model call is involved.

- The settings file is limited to 64 KiB. Replace it atomically when possible. Missing settings clear the bindings. Unreadable or invalid settings suspend effects until a successful check.
- `increases` watches numeric element text by ID. `on` maps event names emitted by the page. Each accepts up to 32 entries. Names are 1–64 ASCII letters, digits, underscores, dots or hyphens.
- Available actions are `move-history`, `pulse-history` and `pulse-attach`. The app chooses the affected controls, reserves space for the moved button and limits effects to one every 400 ms. Effects pause when the page is hidden or expanded over the composer.
- `data` can contain a JSON value to deliver to the running page. Put only data intended for that page here. Editing the HTML source itself requires reopening it.

## Page events and files

Use the injected object when a page needs to receive live input or report a named event. Optional chaining lets the same document run on its own.

```html
<h1>Untitled</h1>
<button id="done">Done</button>
<script>
  const heading = document.querySelector('h1')
  window.feather?.on('data', data => {
    if (typeof data?.title === 'string') heading.textContent = data.title
  })
  window.feather?.on('file', async file => {
    if (file.type === 'text/plain') heading.textContent = (await file.text()).slice(0, 60)
  })
  window.feather?.on('visibility', visible => {
    if (!visible) document.querySelector('video')?.pause()
  })
  document.querySelector('#done').onclick = () => window.feather?.emit('finished')
</script>
```

Map the button click to a pulse and set the heading in the companion file.

```json
{"data":{"title":"First cut"},"on":{"finished":"pulse-history"}}
```

Each `on` call returns an unsubscribe function. Register listeners when the page loads. A file listener makes **Share new files** available. When enabled, the visible page receives a browser `File` for each eligible new selection before chat image resizing. Supported formats are PNG, JPEG, GIF, WebP, AVIF, plain text, CSV, Markdown and JSON up to 8 MiB each. Sharing is separate from effects. It excludes restored attachments, earlier selections, film captures and typed messages. Turning sharing off stops future deliveries. A page can retain data it already received until closed.

A preview has no bridge operation for reading the conversation, selecting paths, sending messages, choosing arbitrary UI controls or executing code in Feather. Closing it clears both permissions.
