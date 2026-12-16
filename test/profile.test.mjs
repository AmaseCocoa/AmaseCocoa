import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const entry = fileURLToPath(new URL("../dist/index.mjs", import.meta.url));
const currentMusic = "<!-- START-LISTENBRAINZ -->\nprevious music\n<!-- END-LASTFM -->";

async function generate(t, { enabled = true, body, status = 200 } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "profile-generator-"));
  t.after(() => rm(directory, { recursive: true }));
  const rss = createServer((_, response) => response.end(
    '<rss version="2.0"><channel><title>Blog</title><link>https://example.test</link><description>Blog</description><item><title>New post</title><link>https://example.test/post</link></item></channel></rss>',
  ));
  rss.listen(0, "127.0.0.1");
  await once(rss, "listening");
  t.after(() => rss.close());
  await writeFile(join(directory, "config.json"), JSON.stringify({
    lastfm: { enable: false },
    listenbrainz: { enable: enabled, username: "fixture-user", range: "week", count: 3 },
    feed: { enable: true, config: { BLOG: { url: `http://127.0.0.1:${rss.address().port}/`, limit: 3 } } },
  }));
  await writeFile(join(directory, "README.md"), currentMusic + "\n<!-- START-BLOG -->\nold post\n<!-- END-BLOG -->\n");
  const stub = join(directory, "stub.mjs");
  await writeFile(stub, `
    import { writeFileSync } from "node:fs";
    globalThis.fetch = async (url) => {
      writeFileSync("requested.txt", String(url));
      return new Response(${status === 204 ? "null" : JSON.stringify(JSON.stringify(body))}, { status: ${status} });
    };
  `);
  const result = await promisify(execFile)(process.execPath, ["--import", stub, entry], { cwd: directory, timeout: 10000 });
  const readme = await readFile(join(directory, "README.md"), "utf8");
  const feeds = JSON.parse(await readFile(join(directory, "feeds.json"), "utf8"));
  const requested = await readFile(join(directory, "requested.txt"), "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  assert.deepEqual(feeds, [{ title: "New post", link: "https://example.test/post" }]);
  assert.match(readme, /\[New post\]\(https:\/\/example\.test\/post\)/);
  return { ...result, readme, requested };
}

test("uses linked credits when available and plain names for unmapped weekly recordings", async (t) => {
  const { readme, requested } = await generate(t, {
    body: { payload: { recordings: [
      { artist_name: "Mapped", artists: [{ artist_credit_name: "Mapped", artist_mbid: "artist-1" }], track_name: "Song", recording_mbid: "track-1" },
      { artist_name: "Unmapped", artists: null, track_name: "Live tape", recording_mbid: null, caa_id: null, caa_release_mbid: null, release_mbid: null },
    ] } },
  });
  assert.equal(requested, "https://api.listenbrainz.org/1/stats/user/fixture-user/recordings?range=week&count=3");
  assert.match(readme, /START-LISTENBRAINZ[\s\S]*END-LISTENBRAINZ/);
  assert.ok(readme.includes("[Mapped](https://listenbrainz.org/artist/artist-1)"));
  assert.ok(readme.includes("[Song](https://listenbrainz.org/track/track-1)"));
  assert.ok(readme.includes("| Unmapped | Live tape |"));
});

test("keeps the last music section and still refreshes feeds on invalid responses", async (t) => {
  const { readme, stderr } = await generate(t, { body: { payload: { recordings: [{ track_name: false }] } } });
  assert.ok(readme.includes(currentMusic));
  assert.match(stderr, /ListenBrainz.*payload\.recordings\.0/);
});

test("keeps the music section without a request when disabled", async (t) => {
  const { readme, requested } = await generate(t, { enabled: false, body: {} });
  assert.equal(requested, null);
  assert.ok(readme.includes(currentMusic));
});

test("keeps existing music on an upstream HTTP error", async (t) => {
  const { readme, stderr } = await generate(t, { body: {}, status: 503 });
  assert.ok(readme.includes(currentMusic));
  assert.match(stderr, /ListenBrainz: HTTP 503/);
});

test("renders no data when weekly statistics have not been calculated", async (t) => {
  const { readme } = await generate(t, { status: 204 });
  assert.match(readme, /START-LISTENBRAINZ -->\nデータなし\n<!-- END-LISTENBRAINZ/);
});
