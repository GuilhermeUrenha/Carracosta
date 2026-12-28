const fs = require('node:fs');
const voice = require('@discordjs/voice');
const path = require('node:path');
const EventEmitter = require('node:events');

const {
  ActionRowBuilder,
  EmbedBuilder,
  PermissionsBitField,
  BaseInteraction,
  StringSelectMenuInteraction,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const Components = require('./Components.class.js');
const QueueMessage = require('./QueueMessage.class.js');
const TrackFetcher = require('./TrackFetcher.class.js');
const TrackResolver = require('./TrackResolver.class.js');
const MusicFolder = require('./MusicFolder.class.js');
const QueueStore = require('./QueueStore.class.js');

module.exports = class ServerQueue {
  static queueMap = new Map();

  static repeat_off = 0;
  static repeat_all = 1;
  static repeat_single = 2;

  static auto_queue_off = 0;
  static auto_queue_on = 1;

  static connect_permissions = [PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak];
  static progress_size = 15;

  connection = null;
  player = null;

  repeat = ServerQueue.repeat_off;
  auto_queue = ServerQueue.auto_queue_off;
  auto_queue_message = null;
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
    try {
      return this.queue_message?.channel;
    } catch (error) {
      this.destroy(error);
    }
  }

  get message() {
    try {
      return this.queue_message?.message;
    } catch (error) {
      this.destroy(error);
    }
  }

  get embed() {
    const [embed] = this.queue_message?.message.embeds;
    return embed ? EmbedBuilder.from(embed) : embed;
  }

  get song() {
    return this.songs?.[0];
  }

  setup_player() {
    this.player_handler = this.player_handler.bind(this);

    this.player = voice.createAudioPlayer({
      behaviors: {
        noSubscriber: voice.NoSubscriberBehavior.Pause,
        maxMissedFrames: 250
      }
    });

    this.player.on(voice.AudioPlayerStatus.Buffering, async () => {
      this.fill_auto_queue();
    });

    this.player.on('error', error => console.error(`Player error: ${error.message}`));

    this.player.on(voice.AudioPlayerStatus.Idle, () => {
      if (this.loading_song) return;
      if (this.repeat === ServerQueue.repeat_off) this.songs.shift();
      else if (this.repeat === ServerQueue.repeat_all) this.songs.push(this.songs.shift());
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

  load_songs(result, resultList = []) {
    if (resultList.length) {
      this.songs.push(...resultList);
    } else {
      if (!result.radio) {
        this.songs.push(result)
      } else {
        if (this.song?.radio) this.songs.shift();
        this.songs.unshift(result)
      }
    }
  }

  save() {
    if (!this.songs.length) return QueueStore.delete(this.guild.id);

    QueueStore.set(this.guild.id, {
      channel_id: this.voice_channel.id,
      repeat: this.repeat,
      songs: this.songs.map(ServerQueue.serialize_song)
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
    queue.songs = saved.songs.map(ServerQueue.deserialize_song);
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

  static serialize_song(song) {
    return {
      id: song.id,
      title: song.title,
      url: song.url,
      duration: song.dur_sec,
      thumb: song.thumb,
      chapters: song.chapters.map(({ title, seconds }) => ({ title, seconds })),
      radio: song.radio
    };
  }

  static deserialize_song(saved) {
    if (saved.radio) return ServerQueue.format_station({ label: saved.title, value: saved.url });
    return ServerQueue.format_song(saved);
  }

  update_queue(interaction = null) {
    this.save();

    let queueText = Components.queueTitle;
    let l = this.songs.length;
    let limit = false;

    if (!this.songs.slice(1).length) queueText += Components.queueEmpty;
    for (const song of this.songs.slice(1).reverse()) {
      l--;
      queueText += `\n${l}\\. ${song.title} \u2013 [${song.dur_raw}]`;
      if (!limit && queueText.length > 1800) limit = true;
    }

    if (limit) {
      queueText = queueText.slice(queueText.length - 1800);
      queueText = queueText.slice(queueText.indexOf('\n'));
      queueText = Components.queueTitle + Components.queueLimit + queueText;
    }

    let footerText = `${this.songs.length} songs in queue.`;

    if (this.repeat === ServerQueue.repeat_all)
      footerText += '  |  Looping queue.';
    else if (this.repeat === ServerQueue.repeat_single)
      footerText += '  |  Looping current.';

    if (this.song?.radio)
      footerText += '  |  Playing Radio. ';

    if (this.player._state.status === voice.AudioPlayerStatus.Paused)
      footerText += '  |  Paused.';

    const display = this.embed;
    display.setTitle('No Song');
    display.setDescription(null);
    display.setThumbnail(null);
    display.setImage(Components.defaultImage);
    display.setFooter({
      text: footerText,
      iconURL: this.guild.client.user.displayAvatarURL()
    });

    if (this.songs.length) {
      display.setImage(this.song.thumb);

      const title = !this.song.radio ? `[${this.song.dur_raw}] - ${this.song.title}` : `Station: ${this.song.title}`;
      display.setTitle(title);

      let descriptionText = '';

      if (!this.song.radio) {
        const timestamp = this.player.state.resource?.playbackDuration ?? 0;
        const progress_bar = this.song.progress_marks.map((milestone, i) => {
          const start = i == 0;
          const end = i == ServerQueue.progress_size - 1;
          const next_milestone = milestone + (this.song.dur_sec * 1000 / (ServerQueue.progress_size));

          if (timestamp >= milestone && timestamp < next_milestone) {
            if (start) return Components.emotes.line.pin_start;
            else if (end) return Components.emotes.line.pin_end;
            return Components.emotes.line.pin;

          } else if (timestamp > milestone) {
            if (start) return Components.emotes.line.start;
            return Components.emotes.line.live;

          } else if (timestamp < milestone) {
            if (end) return Components.emotes.line.end;
            return Components.emotes.line.dead;
          }
        })

        descriptionText += progress_bar.join('');
      }

      if (this.song.chapters.length) {
        const chapters = this.song.chapters.map(c => `[${c.timestamp}] - ${c.title}`);
        chapters[this.song.chapter_index] = `**${chapters[this.song.chapter_index]}**`;

        display.setThumbnail(this.song.thumb);
        descriptionText += '\n' + chapters.join('\n');
      }

      if (descriptionText.length) display.setDescription(descriptionText.slice(0, 4096));
    }

    const radio_button = this.queue_message.get_button('radio');
    if (this.song?.radio) radio_button.setStyle(ButtonStyle.Primary);
    else radio_button.setStyle(ButtonStyle.Secondary);

    const update = {
      content: queueText,
      embeds: [display],
      components: this.queue_message.rows
    };

    const select_menu = interaction && interaction instanceof StringSelectMenuInteraction;
    if (interaction && !select_menu) interaction.update(update).catch(() => this.message.edit(update));
    else this.message.edit(update);
  }

  static format_duration(total_seconds) {
    const hours = Math.floor(total_seconds / 3600);
    const minutes = Math.floor(total_seconds % 3600 / 60);
    const seconds = String(Math.floor(total_seconds % 60)).padStart(2, '0');

    if (!hours) return `${minutes}:${seconds}`;
    return `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`;
  }

  static format_song(track) {
    return {
      id: track.id,
      file: path.join(Components.music_path, `${TrackResolver.file_name(track.id)}.opus`),
      title: track.title,
      url: track.url,
      dur_raw: ServerQueue.format_duration(track.duration),
      dur_sec: track.duration,
      thumb: track.thumb,
      source_info: track.source_info ?? null,
      chapters: track.chapters.map(c => ({ ...c, timestamp: ServerQueue.format_duration(c.seconds) })),
      chapter_index: 0,
      progress_marks: Array(ServerQueue.progress_size).fill(0).map((n, i) => (i * track.duration * 1000) / ServerQueue.progress_size),
      progress_index: 0,
      radio: false
    };
  }

  static format_station(station) {
    return {
      title: station.label,
      url: station.value,
      dur_raw: 0,
      dur_sec: 0,
      thumb: Components.radioImage,
      chapters: [],
      chapter_index: 0,
      progress_marks: [],
      progress_index: 0,
      radio: true
    };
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
      this.apply_player_handler();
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

  apply_player_handler() {
    this.clear_player_interval();
    this.player.off(voice.AudioPlayerStatus.Playing, this.player_handler).once(voice.AudioPlayerStatus.Playing, this.player_handler);
  }

  player_handler(oldState, newState) {
    const milestones = this.song.chapters.map(c => c.seconds * 1000).filter(c => c > 0);
    this.player_interval = global.setInterval(async () => {
      if (!this.player?.state.resource) return;
      let update = false;

      const index = this.song.progress_marks.reduce((result, current, index) => {
        if (result !== null) return result;
        if (this.player.state.resource.playbackDuration >= this.song.progress_marks[index] && this.player.state.resource.playbackDuration < this.song.progress_marks[index + 1]) return index;
        return null;
      }, null);

      if (this.song.progress_index !== index) {
        this.song.progress_index = index;
        update = true;
      }

      if (milestones.length) {
        if (this.song.chapter_index < milestones.length && newState.resource.playbackDuration >= milestones[this.song.chapter_index]) {
          this.song.chapter_index++;
          update = true;
        }
      }

      if (update) this.update_queue();
    }, 5000);

    this.player.once(voice.AudioPlayerStatus.Idle, () => {
      this.clear_player_interval();
    });
  }

  async fill_auto_queue(interaction = null) {
    if (this.auto_queue == ServerQueue.auto_queue_on && this.songs.length >= 1) {
      const track = this.auto_queue_message.components.flatMap(r => r.components).filter(c => c.data.custom_id !== 'refresh').find(b => !b.data.disabled);
      if (track) {
        const disable_button = Components.ButtonFrom(track).setDisabled(true);
        const update_components = this.auto_queue_message.components.map(row => {
          return new ActionRowBuilder().setComponents(row.components.map(b => b.data.custom_id === track.data.custom_id ? disable_button : b));
        });

        this.auto_queue_message.edit({ components: update_components }).catch(console.error);
      }

      let track_id = track?.data.custom_id.replace('track-', '');
      if (!track_id) {
        try {
          const { tracks } = await TrackFetcher.get_recommendations(this.song, 1);
          const [track] = tracks;
          track_id = track.id;
        } catch (error) {
          this.auto_queue = ServerQueue.auto_queue_off;
          this.update_queue(interaction);
          return true;
        }
      }

      const track_info = await TrackResolver.spotify_track(track_id);
      const result = ServerQueue.format_song(track_info);

      this.load_songs(result);
      this.prepare_next_songs();
      this.update_queue(interaction)
      return true;
    }

    return false;
  }

  check_status_next_song() {
    return false;
  }

  static set_queue(message, result, resultList = []) {
    const voice_channel = message.member.voice.channel;
    const queue = ServerQueue.queueMap.get(message.guild.id) ?? new ServerQueue(message.guild, voice_channel);

    const song_list_length = queue.songs.length;
    queue.load_songs(result, resultList);

    const interaction = message instanceof BaseInteraction ? message : null;
    if (result?.radio) return queue.stream_radio(interaction);
    if (song_list_length) {
      queue.update_queue(interaction)
      queue.prepare_next_songs();
    } else queue.stream_song(interaction);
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
    this.auto_queue = ServerQueue.auto_queue_off;

    this.queue_message.reset_buttons();
    if (this.auto_queue_message) this.auto_queue_message.delete().catch(console.error);
    this.update_queue();

    for (const property in this) {
      if (this.hasOwnProperty(property) && this[property] instanceof EventEmitter)
        this[property].removeAllListeners();
      this[property] = null;
    }
  }
}