const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const youtubedl = require('youtube-dl-exec');

const NEW_LINE = '\n'.charCodeAt(0);
const COOKIES_PATH = path.resolve(__dirname, '../.data/cookies.txt');

// Keeps one yt-dlp already started and waiting for a link, so a lookup doesn't wait for it to load.
module.exports = class YtDlp {
  static binary = youtubedl.constants.YOUTUBE_DL_PATH;
  static audio_format = 'bestaudio/best';
  static max_idle_time = 6 * 60 * 60 * 1000;
  static waiting = null;

  // This client gives the same audio without having to run YouTube's scripts.
  // YouTube sometimes refuses its audio (403), so the full lookup leaves it out.
  static light_args = ['--extractor-args', 'youtube:player_client=visionos'];
  static full_args = ['--extractor-args', 'youtube:player_client=default,-visionos'];
  static final_errors = /video unavailable|private video|has been removed|not available in your country/i;

  static base_args() {
    const args = [
      '--no-warnings',
      '--no-playlist',
      '--js-runtimes', `node:${process.execPath}`,
      '--format', YtDlp.audio_format
    ];

    if (YtDlp.cookies_date()) args.push('--cookies', COOKIES_PATH);
    return args;
  }

  static cookies_date() {
    return fs.statSync(COOKIES_PATH, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  }

  static start(is_light) {
    const args = [...YtDlp.base_args(), '--quiet', '--dump-single-json', '--playlist-items', '1', '--batch-file', '-'];
    args.push(...(is_light ? YtDlp.light_args : YtDlp.full_args));

    const child = spawn(YtDlp.binary, args, { windowsHide: true });
    const lookup = { child, is_light, cookies_date: YtDlp.cookies_date() };

    lookup.result = new Promise((resolve, reject) => {
      const output = [];
      let error_output = '';

      // The answer is one line. Using it right away saves waiting for yt-dlp to close.
      child.stdout.on('data', data => {
        output.push(data);
        if (data.at(-1) !== NEW_LINE) return;

        const info = YtDlp.parse(output);
        const is_complete = info && !info.entries?.includes(null);
        if (is_complete) resolve(info);
      });
      child.stderr.on('data', data => error_output = (error_output + data).slice(-2000));
      child.stdin.on('error', () => null);

      child.once('error', reject);
      child.once('close', code => {
        if (YtDlp.waiting === lookup) YtDlp.waiting = null;
        if (code !== 0) return reject(new Error(`yt-dlp: ${error_output.trim() || `exit code ${code}`}`));

        const info = YtDlp.parse(output);
        if (info) resolve(info);
        else reject(new Error('yt-dlp: invalid response'));
      });
    });

    lookup.closed = new Promise(resolve => {
      child.once('error', resolve);
      child.once('close', resolve);
    });

    lookup.result.catch(() => null);
    return lookup;
  }

  static parse(output) {
    try {
      return JSON.parse(Buffer.concat(output).toString('utf8'));
    } catch (error) {
      return null;
    }
  }

  static warm_up() {
    if (YtDlp.waiting) return;

    // The light client doesn't support cookies.
    const lookup = YtDlp.start(!YtDlp.cookies_date());
    YtDlp.waiting = lookup;

    // Replaced from time to time, since Windows may clean the temporary files it depends on.
    lookup.timer = setTimeout(() => {
      YtDlp.discard();
      YtDlp.warm_up();
    }, YtDlp.max_idle_time);
    lookup.timer.unref();
  }

  static discard() {
    const lookup = YtDlp.take_waiting();
    lookup?.child.stdin.end();
  }

  static take_waiting() {
    const lookup = YtDlp.waiting;
    YtDlp.waiting = null;
    clearTimeout(lookup?.timer);
    return lookup;
  }

  static async lookup(url) {
    if (YtDlp.waiting && YtDlp.waiting.cookies_date !== YtDlp.cookies_date()) YtDlp.discard();

    const lookup = YtDlp.take_waiting() ?? YtDlp.start(!YtDlp.cookies_date());

    try {
      return await YtDlp.send(lookup, url);
    } catch (error) {
      if (!lookup.is_light || YtDlp.final_errors.test(error.message)) throw error;

      console.error(`Light lookup failed, trying the full one. ${error.message}`);
      return await YtDlp.send(YtDlp.start(false), url);
    } finally {
      lookup.closed.then(YtDlp.warm_up);
    }
  }

  static send(lookup, url) {
    lookup.child.stdin.end(`${new URL(url).href}\n`);
    return lookup.result;
  }
}
