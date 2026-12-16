import * as v from "valibot";
import { ResponseSchema } from "./schema";

interface MusicConfig {
  username: string;
  range?: string;
  count?: number;
}

function cell(value: string) {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\|\[\]`*_]/g, "\\$&");
}

function credit(value: string, kind: "artist" | "track", id?: string | null) {
  const label = cell(value);
  return id ? `[${label}](https://listenbrainz.org/${kind}/${encodeURIComponent(id)})` : label;
}

// Null means the update failed: leave the last successful section in the README.
export async function renderMarkdown({ username, range, count }: MusicConfig): Promise<string | null> {
  const url = new URL(`https://api.listenbrainz.org/1/stats/user/${encodeURIComponent(username)}/recordings`);
  if (range) url.searchParams.set("range", range);
  if (count !== undefined) url.searchParams.set("count", String(count));

  let response: Response;
  try {
    const token = process.env.LISTENBRAINZ_TOKEN;
    response = await fetch(url, {
      headers: token ? { Authorization: `Token ${token}` } : {},
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    console.warn("ListenBrainz: request failed or timed out; keeping the existing music section.");
    return null;
  }
  if (response.status === 204) return "データなし";
  if (response.status !== 200) {
    console.warn(`ListenBrainz: HTTP ${response.status}; keeping the existing music section.`);
    return null;
  }
  const parsed = v.safeParse(ResponseSchema, await response.json().catch(() => null));
  if (!parsed.success) {
    const paths = [...new Set(parsed.issues.map((issue) => v.getDotPath(issue) ?? "response"))];
    console.warn(`ListenBrainz: invalid response at ${paths.join(", ")}; keeping the existing music section.`);
    return null;
  }

  const { recordings } = parsed.output.payload;
  if (recordings.length === 0) return "データなし";
  const rows = recordings.map((recording) => {
    const artists = recording.artists?.length
      ? recording.artists.map((artist) => credit(artist.artist_credit_name, "artist", artist.artist_mbid)).join(", ")
      : cell(recording.artist_name);
    return `| ${artists} | ${credit(recording.track_name, "track", recording.recording_mbid)} |`;
  });
  return ["| Artist | Track |", "| ---- | ---- |", ...rows].join("\n");
}
