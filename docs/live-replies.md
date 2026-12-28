# Live replies

A local HTML page or video can run in an assistant reply. Select **Open here** or **Review here** beside a file link. The file link itself still opens the usual viewer. One preview runs at a time in each conversation.

**Pin** keeps the page above the messages on a phone and beside them in a wide conversation. **Expand** fills the chat area. **Shrink** or Escape returns to the previous view. Pinning, expanding and receiving a new message keep the same running page. Closing, replacing it, leaving the conversation or reloading the browser can end that session. An unsent film frame is stored with the draft.

## Reviewing video

In a reply, **Frame on pause** starts on. In the regular file viewer it starts off. Play a local film, then pause or scrub while paused. The composer shows one removable JPEG with the playback time and film name. Tap the camera for a manual capture. The next capture from that film replaces its previous unsent frame. Other attachments and any typed note stay put.

Sending the draft includes the film path, playback time in hours, minutes, seconds and milliseconds, and the JPEG. A pause alone never sends a message. The time is the browser's playback position. The review image is limited to 1920 pixels on the long side. Use the source film when you need an exact editing frame number.

## Starting a page from an assistant reply

Put the self-contained page in the chat project. Use a Markdown file link in a completed assistant reply.

```markdown
[Try the counter](./counter.html)
[Review the film](./cut.webm#live)
```

The first project video marked `#live` in the latest reply can open automatically if the chat is visible and no other preview is running. HTML pages always require clicking **Open here** to start. Earlier messages keep their manual controls. Code examples, user text, tool output and remote links do not launch previews.

The inline viewer accepts HTML up to 2 MiB. It runs scripts in an opaque sandbox with a restrictive content security policy. Use inline scripts and styles and embedded media. For a page that needs neighboring assets, external libraries or network requests, use the standard file link.

A page can listen for changes in visibility with `window.feather?.on('visibility', visible => { if (!visible) video.pause() })`. The app keeps attachments and drafts outside the running page.
