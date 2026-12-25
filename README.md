# Facebook Video Extractor

Standalone extractor engine for public Facebook videos and Reels. Give it a video link and it returns the direct MP4 URLs in HD and SD, together with the title, owner, thumbnail, duration, file size, codec and frame size.

This repository contains only the extractor engine. It is written in TypeScript for Node.js, uses the built-in `fetch` and has no runtime dependencies. It reads the player data embedded in the public Facebook video page. No Facebook login or cookies are used, so only public videos work.

## Features

- Parses `facebook.com/watch/?v=`, `/reel/`, `/reels/`, `/videos/`, `video.php`, bare video ids
- Follows `fb.watch` short links and `facebook.com/share/` links, staying on Facebook hosts only
- Returns HD and SD MP4 variants (best first)
- Reads file size, codec (H.264, VP9, AV1, HEVC) and resolution from the start of each MP4
- Reports private, deleted and video-less posts with clear error codes
- In-memory cache, request de-duplication and a concurrency queue
- Optional takedown list through `BLOCKED_VIDEO_IDS` or `data/blocked-videos.txt`

## Requirements

- Node.js 22.6 or newer (runs TypeScript files directly)

## Install

```bash
git clone https://github.com/indirf/facebook-video-extractor.git
cd facebook-video-extractor
npm install
```

## Usage

Command line:

```bash
node examples/extract.ts "https://www.facebook.com/watch/?v=<id>"
```

The example prints the result as JSON.

As a library:

```ts
import { getVideo, resolveVideo, FbError } from "./src/facebook.ts";

const target = await resolveVideo("https://fb.watch/<code>/");
if (target) {
  try {
    const video = await getVideo(target.id, target.kind);
    for (const v of video.variants) {
      console.log(v.label, v.codec, v.url);
    }
  } catch (err) {
    if (err instanceof FbError) console.error(err.code, err.message);
  }
}
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `BLOCKED_VIDEO_IDS` | empty | Optional comma-separated video ids that must not be resolved |

## Project layout

```
src/facebook.ts        Extractor engine (link parser, page reader, MP4 probe, cache)
examples/extract.ts    Command-line usage example
```

## Responsible use

Only download content you own or have permission to use, and respect Facebook's terms and the rights of content creators.

## License

[MIT](LICENSE)

## Online Tool / Credit

If you want to use this tool online without installing anything, visit our website at [Facebook Video İndir](https://indirf.com.tr/).
