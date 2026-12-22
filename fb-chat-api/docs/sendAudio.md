# sendAudio / sendMusic

Send a local audio file, Buffer, or Node.js readable stream as a playable audio attachment.

```js
const fs = require("fs");

await api.sendAudio(threadID, fs.createReadStream("./song.mp3"), "Now playing");
```

A local path and Buffer are also accepted:

```js
await api.sendMusic(threadID, "./song.mp3", "Now playing");
await api.sendAudio(threadID, Buffer.from(audioBytes), "Audio");
```

`sendMusic` is an alias of `sendAudio`. Both use the existing `sendMessage`
upload pipeline: the file is uploaded, its returned `audio_id` is included in
a LightSpeed MEDIA send, and the existing message acknowledgement handling is
used. Keep the source file available until the returned promise settles.

**Important distinction:** this sends a playable uploaded audio attachment. It
does not create a native Messenger music/XMA share card. Nexus-FCA's
`CHANGELOG.md` records that the captured XMA identifier cannot be re-shared
through `attachment_fbids`; the required app-side music registration flow is
not present in the reference archive, so no unverified payload is fabricated.
