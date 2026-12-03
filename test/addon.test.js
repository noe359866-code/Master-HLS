import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { createAddonServer, inspectMediaUrl, parseStremioContentId } from "../server.js";

const servers = [];

after(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve, reject) => {
    if (!server.listening) return resolve();
    server.close((error) => error ? reject(error) : resolve());
  })));
});

function listen(server) {
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

test("accepts only direct HTTP(S) HLS and MP4 URLs", () => {
  assert.equal(inspectMediaUrl("https://cdn.example.org/movie.m3u8?token=abc")?.format, "HLS");
  assert.equal(inspectMediaUrl("https://cdn.example.org/movie.MP4")?.format, "MP4");
  assert.equal(inspectMediaUrl("https://cdn.example.org/movie.mkv"), undefined);
  assert.equal(inspectMediaUrl("https://cdn.example.org/watch?id=123"), undefined);
  assert.equal(inspectMediaUrl("file:///tmp/movie.mp4"), undefined);
  assert.equal(inspectMediaUrl("https://user:pass@cdn.example.org/movie.mp4"), undefined);
});

test("parses Stremio movie and episode IDs", () => {
  assert.deepEqual(parseStremioContentId("movie", "tt1234567"), { imdbId: "tt1234567" });
  assert.deepEqual(parseStremioContentId("series", "tt1234567:2:4"), {
    imdbId: "tt1234567",
    season: 2,
    episode: 4,
  });
  assert.equal(parseStremioContentId("movie", "hls:movie"), undefined);
  assert.equal(parseStremioContentId("series", "tt1234567:0:4"), undefined);
});

test("is stream-only and resolves validated URLs by IMDb ID", async (t) => {
  const requests = [];
  const apiServer = createServer((request, response) => {
    requests.push({
      url: new URL(request.url, "http://resolver.test"),
      authorization: request.headers.authorization,
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      streams: [
        { url: "https://cdn.example.org/title.m3u8?token=test", title: "Primary" },
        { url: "https://cdn.example.org/title.mp4", title: "MP4" },
        { url: "https://cdn.example.org/title.mkv", title: "Must be dropped" },
      ],
    }));
  });
  const apiUrl = await listen(apiServer);

  const addon = createAddonServer({
    resolverApiUrl: `${apiUrl}/resolve`,
    resolverApiToken: "test-token",
  });
  const addonUrl = await listen(addon);

  const manifestResponse = await fetch(`${addonUrl}/manifest.json`);
  const manifest = await manifestResponse.json();
  assert.equal(manifestResponse.status, 200);
  assert.deepEqual(manifest.resources, ["stream"]);
  assert.deepEqual(manifest.catalogs, []);

  const movieResponse = await fetch(`${addonUrl}/stream/movie/tt1234567.json`);
  const movieResult = await movieResponse.json();
  assert.equal(movieResult.streams.length, 2);
  assert.equal(movieResult.streams[0].title, "Primary · HLS");
  assert.equal(movieResult.streams[1].title, "MP4 · MP4");
  assert.equal(requests[0].url.searchParams.get("type"), "movie");
  assert.equal(requests[0].url.searchParams.get("imdb_id"), "tt1234567");
  assert.equal(requests[0].authorization, "Bearer test-token");

  const episodeResponse = await fetch(`${addonUrl}/stream/series/tt1234567%3A2%3A4.json`);
  const episodeResult = await episodeResponse.json();
  assert.equal(episodeResult.streams.length, 2);
  assert.equal(requests[1].url.searchParams.get("type"), "series");
  assert.equal(requests[1].url.searchParams.get("season"), "2");
  assert.equal(requests[1].url.searchParams.get("episode"), "4");

  const invalidIdResponse = await fetch(`${addonUrl}/stream/movie/hls%3Amovie.json`);
  assert.deepEqual(await invalidIdResponse.json(), { streams: [] });
  assert.equal(requests.length, 2);
});

test("stays healthy without an upstream resolver, but returns no streams", async () => {
  const addon = createAddonServer({ resolverApiUrl: "" });
  const addonUrl = await listen(addon);

  const healthResponse = await fetch(`${addonUrl}/health`);
  assert.deepEqual(await healthResponse.json(), { ok: true, resolverConfigured: false });

  const streamResponse = await fetch(`${addonUrl}/stream/movie/tt1234567.json`);
  assert.deepEqual(await streamResponse.json(), { streams: [] });
});
