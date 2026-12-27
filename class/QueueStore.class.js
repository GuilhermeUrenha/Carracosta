const fs = require('node:fs');
const path = require('node:path');

module.exports = class QueueStore {
  static file_path = path.resolve(__dirname, '../json/queues.json');
  static queues = QueueStore.load();

  static load() {
    if (!fs.existsSync(QueueStore.file_path)) return new Map();

    try {
      const data = JSON.parse(fs.readFileSync(QueueStore.file_path, 'utf8'));
      return new Map(Object.entries(data));
    } catch (error) {
      console.error(`Could not read the saved queues: ${error.message}`);
      return new Map();
    }
  }

  static get(guild_id) {
    return QueueStore.queues.get(guild_id);
  }

  static set(guild_id, queue_data) {
    const current = JSON.stringify(QueueStore.queues.get(guild_id));
    if (current === JSON.stringify(queue_data)) return;

    QueueStore.queues.set(guild_id, queue_data);
    QueueStore.write();
  }

  static delete(guild_id) {
    if (QueueStore.queues.delete(guild_id)) QueueStore.write();
  }

  // Writes to a temporary file first, so a crash never leaves a half-written file.
  static write() {
    const temp_path = `${QueueStore.file_path}.tmp`;

    try {
      fs.writeFileSync(temp_path, JSON.stringify(Object.fromEntries(QueueStore.queues)), 'utf8');
      fs.renameSync(temp_path, QueueStore.file_path);
    } catch (error) {
      console.error(`Could not save the queues: ${error.message}`);
    }
  }
}
