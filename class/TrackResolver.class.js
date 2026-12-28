const fs = require('node:fs');
const path = require('node:path');
const youtubedl = require('youtube-dl-exec');

const Components = require('./Components.class.js');
const TrackFetcher = require('./TrackFetcher.class.js');
const TrackDownload = require('./TrackDownload.class.js');
const YtDlp = require('./YtDlp.class.js');

const YOUTUBE_HOSTS = ['youtube.com', 'youtu.be'];
const VIDEOS_ONLY = 'EgIQAfABAQ==';
const SEARCH_PREFIX = 'ytsearch1:';
const COOKIES_PATH = path.resolve(__dirname, '../.data/cookies.txt');

function matches_host(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function ytdlp(url, flags) {
  const options = {
    noWarnings: true,
    jsRuntimes: `node:${process.execPath}`,
    ...flags
  };

  if (YtDlp.cookies_date()) options.cookies = COOKIES_PATH;
  return youtubedl(url, options);
}

module.exports = class TrackResolver {
  static playlist_limit = 100;
  static downloads = new Map();

  // Returns a list of tracks, or null when the link is not supported.
  static async resolve(content) {
    const text = content.trim();
    if (!/^https?:\/\//i.test(text)) return TrackResolver.search(text);

    let url;
    try {
      url = new URL(text);
    } catch (error) {
      return null;
    }

    if (YOUTUBE_HOSTS.some(host => matches_host(url.hostname, host))) return TrackResolver.youtube(url);
    if (matches_host(url.hostname, 'soundcloud.com')) return TrackResolver.soundcloud(url);
    if (matches_host(url.hostname, 'spotify.com')) return TrackResolver.spotify(url);
    if (matches_host(url.hostname, 'deezer.com')) return TrackResolver.deezer(url);
    return null;
  }

  static async search_youtube(query) {
    const search = new URLSearchParams({ search_query: query, sp: VIDEOS_ONLY });
    const result = await YtDlp.lookup(`https://www.youtube.com/results?${search}`);
    return (result.entries ?? []).filter(Boolean);
  }

  static async search(query) {
    const results = await TrackResolver.search_youtube(query);
    return results.map(TrackResolver.with_source_info);
  }

  static async youtube(url) {
    const list_id = url.searchParams.get('list');
    const is_mix = list_id?.startsWith('RD');
    const is_playlist = list_id && !is_mix && !matches_host(url.hostname, 'youtu.be');

    if (is_playlist) {
      const playlist = await ytdlp(`https://www.youtube.com/playlist?list=${encodeURIComponent(list_id)}`, {
        dumpSingleJson: true,
        flatPlaylist: true,
        playlistEnd: TrackResolver.playlist_limit
      });

      return (playlist.entries ?? [])
        .filter(entry => entry?.duration)
        .map(TrackResolver.from_ytdlp);
    }

    const video = await YtDlp.lookup(url.href);
    return [TrackResolver.with_source_info(video)];
  }

  static async soundcloud(url) {
    const result = await ytdlp(url.href, {
      dumpSingleJson: true,
      playlistEnd: TrackResolver.playlist_limit,
      ignoreErrors: true
    });

    const entries = result.entries ?? [result];
    return entries.filter(Boolean).map(TrackResolver.from_ytdlp);
  }

  static async spotify(url) {
    const [, type, id] = url.pathname.match(/\/(track|album|playlist)\/([A-Za-z0-9]+)/) ?? [];

    switch (type) {
      case 'track':
        return [await TrackResolver.spotify_track(id)];

      case 'album': {
        const album = await TrackFetcher.spotify_get(`/albums/${id}`);
        return album.tracks.items.map(track => TrackResolver.from_spotify({ ...track, album }));
      }

      case 'playlist':
        return TrackResolver.spotify_playlist(id);

      default:
        return null;
    }
  }

  static async spotify_track(id) {
    const track = await TrackFetcher.spotify_get(`/tracks/${id}`);
    return TrackResolver.from_spotify(track);
  }

  static async spotify_playlist(id) {
    const page_size = 50;
    const tracks = [];

    for (let offset = 0; offset < TrackResolver.playlist_limit; offset += page_size) {
      const page = await TrackFetcher.spotify_get(`/playlists/${id}/items?limit=${page_size}&offset=${offset}`);

      for (const entry of page.items) {
        const track = entry.item ?? entry.track;
        if (track?.id && track.artists) tracks.push(TrackResolver.from_spotify(track));
      }

      if (!page.next) break;
    }

    return tracks;
  }

  static async deezer(url) {
    let link = url;
    if (url.hostname === 'link.deezer.com') {
      const response = await fetch(url);
      link = new URL(response.url);
    }

    const [, type, id] = link.pathname.match(/\/(track|album|playlist)\/(\d+)/) ?? [];
    if (!type) return null;

    const response = await fetch(`https://api.deezer.com/${type}/${id}`);
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(`Deezer: ${data.error?.message ?? response.status}`);

    if (type === 'track') return [TrackResolver.from_deezer(data, data.album)];

    const album = type === 'album' ? data : null;
    return data.tracks.data
      .slice(0, TrackResolver.playlist_limit)
      .map(track => TrackResolver.from_deezer(track, album ?? track.album));
  }

  static with_source_info(info) {
    const { subtitles, automatic_captions, heatmap, ...source_info } = info;
    return { ...TrackResolver.from_ytdlp(info), source_info };
  }

  static from_ytdlp(info) {
    return {
      id: `${info.extractor_key ?? info.ie_key ?? 'yt'}-${info.id}`,
      title: info.title,
      url: info.webpage_url ?? info.url,
      duration: Math.round(info.duration ?? 0),
      thumb: info.thumbnail ?? info.thumbnails?.at(-1)?.url ?? null,
      chapters: (info.chapters ?? []).map(chapter => ({ title: chapter.title, seconds: chapter.start_time }))
    };
  }

  // Spotify and Deezer tracks are only searched on YouTube when it's time to download them.
  static from_metadata({ id, name, artists, duration, thumb }) {
    const artist_names = artists.join(', ');

    return {
      id,
      title: `${artist_names} - ${name}`,
      url: `${SEARCH_PREFIX}${artist_names} ${name} provided to youtube`,
      duration: Math.round(duration),
      thumb: thumb ?? null,
      chapters: []
    };
  }

  static from_spotify(track) {
    return TrackResolver.from_metadata({
      id: `spotify-${track.id}`,
      name: track.name,
      artists: track.artists.map(artist => artist.name),
      duration: track.duration_ms / 1000,
      thumb: track.album?.images?.[0]?.url
    });
  }

  static from_deezer(track, album) {
    const artists = track.contributors ?? [track.artist];

    return TrackResolver.from_metadata({
      id: `deezer-${track.id}`,
      name: track.title,
      artists: artists.map(artist => artist.name),
      duration: track.duration,
      thumb: album?.cover_xl
    });
  }

  // Tracks from Spotify, Deezer and playlists don't have their audio details yet.
  static async find_source(url) {
    if (!url.startsWith(SEARCH_PREFIX)) return YtDlp.lookup(url);

    const [info] = await TrackResolver.search_youtube(url.slice(SEARCH_PREFIX.length));
    if (!info) throw new Error('No results on YouTube.');
    return info;
  }

  static file_name(id) {
    return id.replace(/[^\w-]/g, '_');
  }

  static download(song) {
    const active_download = TrackResolver.downloads.get(song.file);
    if (active_download) return active_download;

    const args = [...YtDlp.base_args(), '--quiet', '--match-filter', '!is_live', '--load-info-json', '-', '--output', '-'];

    // Details from an earlier lookup expire, so they're only used once.
    const info = song.source_info ?? TrackResolver.find_source(song.url);
    song.source_info = null;

    const download = new TrackDownload(song.file, YtDlp.binary, args, info);

    TrackResolver.downloads.set(song.file, download);
    download.finished.catch(() => null).then(() => TrackResolver.downloads.delete(song.file));
    return download;
  }
}
