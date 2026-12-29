const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { EventEmitter } = require('node:events');
const ffmpeg_static = require('ffmpeg-static');

const DirectSource = require('./DirectSource.class.js');
const YtDlp = require('./YtDlp.class.js');

const FFMPEG_PATH = ffmpeg_static && fs.existsSync(ffmpeg_static) ? ffmpeg_static : 'ffmpeg';

// Downloads and converts a song, and lets it be played while the file is still growing.
module.exports = class TrackDownload extends EventEmitter {
  static start_size = 32 * 1024;

  size = 0;
  done = false;

  constructor(file, ytdlp_path, ytdlp_args, info_promise) {
    super();
    this.setMaxListeners(0);

    this.file = file;
    this.part_file = `${file}.part`;

    this.started = new Promise((resolve, reject) => {
      this.on('progress', () => this.size >= TrackDownload.start_size && resolve());
      this.once('finish', resolve);
      this.once('failed', reject);
    });

    this.finished = this.run(ytdlp_path, ytdlp_args, info_promise);
    this.started.catch(() => null);
    this.finished.catch(() => null);
  }

  static async open_source(ytdlp_path, ytdlp_args, info) {
    const direct = DirectSource.from_info(info);

    // Without a direct address (such as SoundCloud's), yt-dlp downloads from the details already found.
    if (!direct) {
      const ytdlp = spawn(ytdlp_path, [...ytdlp_args, '--load-info-json', '-'], { windowsHide: true });
      ytdlp.stdin.on('error', () => null);
      ytdlp.stdin.end(JSON.stringify(info));
      return { ytdlp };
    }

    try {
      return { direct_stream: await new DirectSource(direct).open() };
    } catch (error) {
      console.error(`${error.message} for "${info.title}". Looking it up again with yt-dlp.`);
    }

    // A refused address stays refused, so this gets a new one from a different client.
    const ytdlp = spawn(ytdlp_path, [...ytdlp_args, ...YtDlp.full_args, '--', info.webpage_url], { windowsHide: true });
    return { ytdlp };
  }

  async run(ytdlp_path, ytdlp_args, info_promise) {
    let info;
    try {
      info = await info_promise;
    } catch (error) {
      this.done = true;
      this.emit('failed', error);
      throw error;
    }

    const { ytdlp, direct_stream } = await TrackDownload.open_source(ytdlp_path, ytdlp_args, info);
    const ffmpeg = spawn(FFMPEG_PATH, [
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-vn',
      '-c:a', 'libopus',
      '-b:a', '160k',
      '-ar', '48000',
      '-ac', '2',
      '-f', 'ogg',
      'pipe:1'
    ], { windowsHide: true });

    const output = fs.createWriteStream(this.part_file);
    ffmpeg.stdout.on('data', chunk => {
      output.write(chunk, error => {
        if (error) return;
        this.size += chunk.length;
        this.emit('progress');
      });
    });

    // Broken pipes are expected when one of the programs stops early. The exit codes tell what went wrong.
    ffmpeg.stdin.on('error', () => null);

    if (ytdlp) ytdlp.stdout.pipe(ffmpeg.stdin);

    try {
      const written = new Promise((resolve, reject) => {
        output.once('error', reject);
        ffmpeg.stdout.once('close', () => output.end(resolve));
      });

      await Promise.all([
        ytdlp ? TrackDownload.wait_exit(ytdlp, 'yt-dlp') : pipeline(direct_stream, ffmpeg.stdin),
        TrackDownload.wait_exit(ffmpeg, 'ffmpeg'),
        written
      ]);

      if (!this.size) throw new Error('No audio downloaded.');

      fs.renameSync(this.part_file, this.file);
      this.done = true;
      this.emit('finish');
    } catch (error) {
      ytdlp?.kill();
      ffmpeg.kill();
      this.done = true;
      this.emit('failed', error);
      output.close(() => fs.rm(this.part_file, { force: true }, () => null));
      throw error;
    }
  }

  static wait_exit(child, name) {
    return new Promise((resolve, reject) => {
      let error_output = '';
      child.stderr.on('data', data => error_output = (error_output + data).slice(-2000));

      child.once('error', reject);
      child.once('close', code => {
        if (code === 0) resolve();
        else reject(new Error(`${name}: ${error_output.trim() || `exit code ${code}`}`));
      });
    });
  }

  create_stream() {
    const download = this;
    const fd = fs.openSync(fs.existsSync(this.file) ? this.file : this.part_file, 'r');
    let position = 0;

    return new Readable({
      read(size) {
        const read_next = () => {
          const available = download.size - position;

          if (!available) {
            if (download.done) return this.push(null);

            const retry = () => {
              download.off('progress', retry);
              download.off('finish', retry);
              download.off('failed', retry);
              if (!this.destroyed) read_next();
            };

            download.on('progress', retry);
            download.on('finish', retry);
            download.on('failed', retry);
            return;
          }

          const buffer = Buffer.alloc(Math.min(size, available));
          fs.read(fd, buffer, 0, buffer.length, position, (error, bytes_read) => {
            if (error) return this.destroy(error);

            position += bytes_read;
            this.push(buffer.subarray(0, bytes_read));
          });
        };

        read_next();
      },
      destroy(error, callback) {
        fs.close(fd, close_error => callback(error ?? close_error));
      }
    });
  }
}
