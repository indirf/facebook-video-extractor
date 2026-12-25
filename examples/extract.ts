/**
 * CLI example: print the MP4 variants of a public Facebook video or Reel as JSON.
 *
 *   node examples/extract.ts "https://www.facebook.com/watch/?v=<id>"
 *   node examples/extract.ts "https://www.facebook.com/reel/<id>"
 *   node examples/extract.ts "https://fb.watch/<code>/"
 *
 * Requires Node.js 22.6+. No npm dependencies.
 */
import { FbError, getVideo, resolveVideo } from "../src/facebook.ts";

const input = process.argv[2];
if (!input) {
  console.error('Usage: node examples/extract.ts "<facebook video, reel or fb.watch url>"');
  process.exit(1);
}

const target = await resolveVideo(input);
if (!target) {
  console.error("Not a valid Facebook video link.");
  process.exit(1);
}

try {
  const video = await getVideo(target.id, target.kind);
  console.log(JSON.stringify(video, null, 2));
} catch (e) {
  if (e instanceof FbError) {
    console.error(`[${e.code}] ${e.message}`);
    process.exit(2);
  }
  throw e;
}
