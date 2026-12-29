const fs = require('node:fs');
const voice = require('@discordjs/voice');
const EventEmitter = require('node:events');

const {
  PermissionsBitField,
  BaseInteraction,
  StringSelectMenuInteraction,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const QueueMessage = require('./QueueMessage.class.js');
const TrackResolver = require('./TrackResolver.class.js');
const MusicFolder = require('./MusicFolder.class.js');
const QueueStore = require('./QueueStore.class.js');
const QueueView = require('./QueueView.class.js');
const Song = require('./Song.class.js');

module.exports = class ServerQueue {
  static queueMap = new Map();

  static repeat_off = 0;
  static repeat_all = 1;
  static repeat_single = 2;

  static connect_permissions = [PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak];
  static progress_interval = 5000;

  connection = null;
  player = null;

  repeat = ServerQueue.repeat_off;
  player_interval = null;

  songs = [];
  prepared_songs = new Map();
  preparing = false;
  loading_song = null;

  constructor(guild, voice_channel) {
    this.guild = guild;
    this.voice_channel = voice_channel;

    this.queue_message = QueueMessage.messageMap.get(this.guild.id);
    if (this.queue_message?.disabled) this.queue_message.enable_buttons();

    this.setup_player();
    this.setup_connection();

    ServerQueue.queueMap.set(this.guild.id, this);
  }

  get channel() {
    return this.queue_message?.channel;
  }

  get message() {
    return this.queue_message?.message;
  }

  get song() {
    return this.songs?.[0];
  }

  get position() {
    return this.player.state.resource?.playbackDuration ?? 0;
  }

  setup_player() {
    this.start_progress = this.start_progress.bind(this);

    this.player = voice.createAudioPlayer({
      behaviors: {
        noSubscriber: voice.NoSubscriberBehavior.Pause,
        maxMissedFrames: 250
      }
    });

    this.player.on('error', error => console.error(`Player error: ${error.message}`));

    this.player.on(voice.AudioPlayerStatus.Idle, () => {
      if (this.loading_song) return;
      this.advance();
      this.stream_song();
    });
  }

  setup_connection() {
    if (this.connection) this.connection.removeAllListeners();

    this.connection = voice.joinVoiceChannel({
      channelId: this.voice_channel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator
    });

    this.connection.subscribe(this.player);
    this.connection.on(voice.VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          voice.entersState(this.connection, voice.VoiceConnectionStatus.Signalling, 5000),
          voice.entersState(this.connection, voice.VoiceConnectionStatus.Connecting, 5000)
        ]);
      } catch (error) {
        this.destroy(error);
      }
    });
  }

  add_songs(songs) {
    this.songs.push(...songs);
  }

  add_radio(station) {
    if (this.song?.radio) this.songs.shift();
    this.songs.unshift(station);
  }

  advance() {
    if (this.repeat === ServerQueue.repeat_off) this.songs.shift();
    else if (this.repeat === ServerQueue.repeat_all) this.songs.push(this.songs.shift());
  }

  save() {
    if (!this.songs.length) return QueueStore.delete(this.guild.id);

    QueueStore.set(this.guild.id, {
      channel_id: this.voice_channel.id,
      repeat: this.repeat,
      songs: this.songs.map(song => song.serialize())
    });
  }

  static async restore(guild) {
    const saved = QueueStore.get(guild.id);
    if (!saved) return false;

    const channel = await guild.channels.fetch(saved.channel_id).catch(() => null);
    const has_message = QueueMessage.messageMap.get(guild.id)?.message;

    if (!has_message || !channel?.joinable || !await ServerQueue.has_listeners(guild, channel)) {
      QueueStore.delete(guild.id);
      return false;
    }

    const queue = new ServerQueue(guild, channel);
    queue.repeat = saved.repeat;
    queue.songs = saved.songs.map(Song.restore);
    if (queue.repeat !== ServerQueue.repeat_off) queue.queue_message.get_button('repeat').setStyle(ButtonStyle.Primary);

    console.log(`[Restored: ${queue.songs.length} songs in ${guild.name}]`);
    await queue.stream_song();
    return true;
  }

  static async has_listeners(guild, channel) {
    const user_ids = guild.voiceStates.cache
      .filter(state => state.channelId === channel.id)
      .map(state => state.id);
    if (!user_ids.length) return false;

    const members = await guild.members.fetch({ user: user_ids });
    return members.some(member => !member.user.bot);
  }

  update_queue(interaction = null) {
    this.save();

    const update = QueueView.render(this);
    const can_update = interaction && !(interaction instanceof StringSelectMenuInteraction);

    if (can_update) interaction.update(update).catch(() => this.message.edit(update));
    else this.message.edit(update);
  }

  static clean_music_folder() {
    const files_in_use = new Set();
    for (const download of TrackResolver.downloads.values())
      files_in_use.add(download.file).add(download.part_file);

    for (const queue of ServerQueue.queueMap.values())
      queue.songs.forEach(song => files_in_use.add(song.file));

    try {
      MusicFolder.clean(files_in_use);
    } catch (error) {
      console.error(`Error cleaning the music folder: ${error.message}`);
    }
  }

  static download_song(song) {
    const is_active = TrackResolver.downloads.has(song.file);
    const download = TrackResolver.download(song);

    if (!is_active) download.finished.then(ServerQueue.clean_music_folder).catch(() => null);
    return download;
  }

  // Finished songs play from the file, new ones start as soon as the first seconds arrive.
  static async open_song(song) {
    if (fs.existsSync(song.file)) {
      MusicFolder.touch(song.file);
      return fs.createReadStream(song.file);
    }

    const start_time = Date.now();
    const download = ServerQueue.download_song(song);
    await download.started;

    console.log(`[Started: "${song.title}" in ${((Date.now() - start_time) / 1000).toFixed(1)}s]`);
    return download.create_stream();
  }

  prepare_song(song) {
    if (!this.prepared_songs.has(song.id)) {
      const download = fs.existsSync(song.file) ? Promise.resolve() : ServerQueue.download_song(song).finished;
      this.prepared_songs.set(song.id, download);
    }

    return this.prepared_songs.get(song.id);
  }

  reset_prepared_songs() {
    this.prepared_songs.clear();
    this.prepare_next_songs();
  }

  async prepare_next_songs() {
    if (this.preparing) return;
    this.preparing = true;

    while (this.songs && this.prepared_songs.size < 5) {
      const song = this.songs.slice(1).find(song => !song.radio && !this.prepared_songs.has(song.id));
      if (!song) break;

      await this.prepare_song(song).catch(error => console.error(`Failed to prepare "${song.title}": ${error.message}`));
    }

    this.preparing = false;
  }

  async stream_song(interaction = null) {
    const song = this.song;

    if (!song) {
      this.loading_song = null;
      this.prepared_songs.clear();
      this.player.stop();
      return this.update_queue(interaction);
    }

    this.save();
    if (song.radio) return this.stream_radio(interaction);

    this.loading_song = song;
    if (!fs.existsSync(song.file)) {
      this.channel?.sendTyping().catch(console.error);
      if (interaction) interaction.deferUpdate().catch(() => null);
    }

    try {
      const stream = await ServerQueue.open_song(song);
      if (this.loading_song !== song) return stream.destroy();

      const resource = voice.createAudioResource(stream, {
        inputType: voice.StreamType.OggOpus
      });

      this.loading_song = null;
      this.prepared_songs.delete(song.id);
      song.reset_progress();
      this.watch_progress();
      this.player.play(resource);
      this.update_queue(interaction);
      this.prepare_next_songs();
    } catch (error) {
      if (this.loading_song !== song) return;
      console.error(`Invalid source "${song.title}": ${error.message}`);

      this.prepared_songs.delete(song.id);
      this.songs.shift();
      this.channel?.send('Invalid source. Please try another.').then(QueueMessage.delete_message_timeout).catch(console.error);
      return this.stream_song(interaction);
    }
  }

  stream_radio(interaction = null) {
    this.loading_song = null;
    this.clear_player_interval();

    const resource = voice.createAudioResource(this.song.url, {
      inputType: voice.StreamType.Opus //source.type
    });

    this.player.play(resource);
    this.update_queue(interaction);
  }

  clear_player_interval() {
    global.clearInterval(this.player_interval);
    this.player_interval = null;
  }

  watch_progress() {
    this.clear_player_interval();
    this.player.off(voice.AudioPlayerStatus.Playing, this.start_progress);
    this.player.once(voice.AudioPlayerStatus.Playing, this.start_progress);
  }

  start_progress() {
    this.player_interval = global.setInterval(() => {
      if (!this.player?.state.resource || !this.song) return;
      if (this.song.update_progress(this.position)) this.update_queue();
    }, ServerQueue.progress_interval);

    this.player.once(voice.AudioPlayerStatus.Idle, () => this.clear_player_interval());
  }

  static get_or_create(source) {
    const { guild, member } = source;
    return ServerQueue.queueMap.get(guild.id) ?? new ServerQueue(guild, member.voice.channel);
  }

  static play_songs(source, songs) {
    const queue = ServerQueue.get_or_create(source);
    const was_empty = !queue.songs.length;
    queue.add_songs(songs);

    if (was_empty) return queue.stream_song();

    queue.update_queue();
    queue.prepare_next_songs();
  }

  static play_radio(source, station) {
    const queue = ServerQueue.get_or_create(source);
    queue.add_radio(station);
    queue.stream_radio();
  }

  static check_user_queue(queue, voice_channel, interaction) {
    const is_interaction = interaction instanceof BaseInteraction;

    if (!voice_channel || (queue && queue?.voice_channel?.id !== voice_channel?.id)) {
      const message = queue?.voice_channel.id ? `Please join the bot's voice channel.` : `Please join a voice channel.`;

      if (is_interaction) interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
      else interaction.channel.send(`<@${interaction.member.id}> ${message}`).then(QueueMessage.delete_message_timeout);
      return false;
    }

    return true;
  }

  destroy(error = null) {
    if (!this.guild) return;
    this.clear_player_interval();
    this.loading_song = null;

    ServerQueue.queueMap.delete(this.guild.id);
    if (error) console.error(error);

    if (this.connection && this.connection.state.status !== voice.VoiceConnectionStatus.Destroyed) this.connection.destroy();
    this.songs = [];
    this.prepared_songs.clear();
    this.repeat = ServerQueue.repeat_off;

    this.queue_message.reset_buttons();
    this.update_queue();

    for (const property in this) {
      if (this.hasOwnProperty(property) && this[property] instanceof EventEmitter)
        this[property].removeAllListeners();
      this[property] = null;
    }
  }
}