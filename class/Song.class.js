const path = require('node:path');

const Components = require('./Components.class.js');

const PROGRESS_SIZE = 15;

module.exports = class Song {
  static from_track(track) {
    const song = new Song();

    song.id = track.id;
    song.file = path.join(Components.music_path, `${Song.file_name(track.id)}.opus`);
    song.title = track.title;
    song.url = track.url;
    song.dur_raw = Song.format_duration(track.duration);
    song.dur_sec = track.duration;
    song.thumb = track.thumb;
    song.source_info = track.source_info ?? null;
    song.chapters = track.chapters.map(({ title, seconds }) => ({
      title,
      seconds,
      timestamp: Song.format_duration(seconds)
    }));
    song.progress_marks = Array.from({ length: PROGRESS_SIZE }, (_, i) => (i * track.duration * 1000) / PROGRESS_SIZE);
    song.radio = false;

    song.reset_progress();
    return song;
  }

  static from_station(station) {
    const song = new Song();

    song.title = station.label;
    song.url = station.value;
    song.dur_raw = 0;
    song.dur_sec = 0;
    song.thumb = Components.radioImage;
    song.chapters = [];
    song.progress_marks = [];
    song.radio = true;

    song.reset_progress();
    return song;
  }

  static restore(saved) {
    if (saved.radio) return Song.from_station({ label: saved.title, value: saved.url });
    return Song.from_track(saved);
  }

  serialize() {
    return {
      id: this.id,
      title: this.title,
      url: this.url,
      duration: this.dur_sec,
      thumb: this.thumb,
      chapters: this.chapters.map(({ title, seconds }) => ({ title, seconds })),
      radio: this.radio
    };
  }

  reset_progress() {
    this.progress_index = 0;
    this.chapter_index = 0;
  }

  // Returns true when the progress bar or the current chapter moved.
  update_progress(position) {
    const mark_index = this.progress_marks.findIndex((mark, i) => position >= mark && position < this.progress_marks[i + 1]);
    const progress_index = mark_index === -1 ? null : mark_index;
    const progress_changed = this.progress_index !== progress_index;
    this.progress_index = progress_index;

    const next_chapter = this.chapters.filter(({ seconds }) => seconds > 0)[this.chapter_index];
    const chapter_changed = Boolean(next_chapter) && position >= next_chapter.seconds * 1000;
    if (chapter_changed) this.chapter_index++;

    return progress_changed || chapter_changed;
  }

  static file_name(id) {
    return id.replace(/[^\w-]/g, '_');
  }

  static format_duration(total_seconds) {
    const hours = Math.floor(total_seconds / 3600);
    const minutes = Math.floor(total_seconds % 3600 / 60);
    const seconds = String(Math.floor(total_seconds % 60)).padStart(2, '0');

    if (!hours) return `${minutes}:${seconds}`;
    return `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`;
  }
}
