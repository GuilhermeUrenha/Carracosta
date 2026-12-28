const fs = require('node:fs');
const path = require('node:path');

const Components = require('./Components.class.js');

module.exports = class MusicFolder {
  static max_age = 3 * 24 * 60 * 60 * 1000;
  static max_size = (Number(process.env.musicMaxGb) || 2) * 1024 ** 3;
  static clean_interval = 60 * 60 * 1000;

  // The modified date is used as "last played".
  static touch(file) {
    const now = new Date();
    fs.utimesSync(file, now, now);
  }

  static list_files() {
    fs.mkdirSync(Components.music_path, { recursive: true });

    return fs.readdirSync(Components.music_path)
      .filter(name => name.endsWith('.opus') || name.endsWith('.part'))
      .map(name => {
        const file = path.join(Components.music_path, name);
        const { size, mtimeMs } = fs.statSync(file);
        return { file, size, last_played: mtimeMs };
      })
      .sort((a, b) => a.last_played - b.last_played);
  }

  static clean(files_in_use) {
    const files = MusicFolder.list_files();
    let total_size = files.reduce((total, { size }) => total + size, 0);
    let file_count = 0;

    for (const { file, size, last_played } of files) {
      const expired = Date.now() - last_played > MusicFolder.max_age;
      const over_limit = total_size > MusicFolder.max_size;

      if (!expired && !over_limit) break;
      if (files_in_use.has(file)) continue;

      try {
        fs.unlinkSync(file);
        total_size -= size;
        file_count++;
      } catch (error) {
        console.error(`Error deleting file ${file}: ${error.message}`);
      }
    }

    if (file_count) console.log(`[Cleared: ${file_count}]`);
  }
}
