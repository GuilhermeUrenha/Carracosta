const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const youtubedl = require('youtube-dl-exec');

const COOKIES_PATH = path.resolve(__dirname, '../.data/cookies.txt');

// Keeps one yt-dlp already started and waiting for a link, so a lookup doesn't wait for it to load.
module.exports = class YtDlp {
  static binary = youtubedl.constants.YOUTUBE_DL_PATH;
  static audio_format = 'bestaudio/best';
  static max_idle_time = 6 * 60 * 60 * 1000;
  static waiting = null;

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

  static start() {
    const args = [...YtDlp.base_args(), '--quiet', '--dump-single-json', '--playlist-items', '1', '--batch-file', '-'];
    const child = spawn(YtDlp.binary, args, { windowsHide: true });
    const lookup = { child, cookies_date: YtDlp.cookies_date() };

    lookup.result = new Promise((resolve, reject) => {
      const output = [];
      let error_output = '';

      child.stdout.on('data', data => output.push(data));
      child.stderr.on('data', data => error_output = (error_output + data).slice(-2000));
      child.stdin.on('error', () => null);

      child.once('error', reject);
      child.once('close', code => {
        if (YtDlp.waiting === lookup) YtDlp.waiting = null;
        if (code !== 0) return reject(new Error(`yt-dlp: ${error_output.trim() || `exit code ${code}`}`));

        try {
          resolve(JSON.parse(Buffer.concat(output).toString('utf8')));
        } catch (error) {
          reject(new Error(`yt-dlp: invalid response (${error.message})`));
        }
      });
    });

    lookup.result.catch(() => null);
    return lookup;
  }

  static warm_up() {
    if (YtDlp.waiting) return;

    const lookup = YtDlp.start();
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

    const lookup = YtDlp.take_waiting() ?? YtDlp.start();
    lookup.child.stdin.end(`${new URL(url).href}\n`);

    try {
      return await lookup.result;
    } finally {
      YtDlp.warm_up();
    }
  }
}
