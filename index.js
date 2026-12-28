const fs = require('node:fs');
const path = require('node:path');
const voice = require('@discordjs/voice');
require('dotenv').config();

const Components = require('./class/Components.class');
const ServerQueue = require('./class/ServerQueue.class');
const QueueMessage = require('./class/QueueMessage.class');
const TrackFetcher = require('./class/TrackFetcher.class');
const TrackResolver = require('./class/TrackResolver.class');
const MusicFolder = require('./class/MusicFolder.class');
const YtDlp = require('./class/YtDlp.class');

const {
  Client,
  Collection,
  ActionRowBuilder,
  Events,
  GatewayIntentBits,
  ActivityType,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates
  ]
});

client.on(Events.Error, console.error);
process.on('unhandledRejection', console.error);

client.login(process.env.token).catch(error => {
  console.error(error);
  process.exit(1);
});

// Commands
client.commands = new Collection();
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

for (const file of commandFiles) {
  const filePath = path.join(commandsPath, file);
  const command = require(filePath);
  if ('data' in command && 'execute' in command)
    client.commands.set(command.data.name, command);
  else
    console.log(`[${filePath} missing required 'data'/'execute'.]`);
}

client.once(Events.ClientReady, async function (client) {
  console.log('[Ready.]');
  const guilds = await client.guilds.fetch();

  const total_servers = guilds.size;
  client.user.setPresence({
    status: 'online',
    activities: [{
      name: `${total_servers} servers.`,
      type: ActivityType.Listening
    }]
  });

  YtDlp.warm_up();
  QueueMessage.guild_file_handler(client);
  await QueueMessage.reset_setups(guilds);
  await Promise.all(guilds.map(resume_guild));

  ServerQueue.clean_music_folder();
  setInterval(ServerQueue.clean_music_folder, MusicFolder.clean_interval);
});

async function resume_guild(guild_obj) {
  try {
    const guild = await guild_obj.fetch();
    if (ServerQueue.queueMap.has(guild.id)) return;
    if (await ServerQueue.restore(guild)) return;

    const voice_channel = guild.members.me.voice?.channel;
    if (voice_channel) new ServerQueue(guild, voice_channel);
  } catch (error) {
    console.error(`Could not resume guild ${guild_obj.id}:`, error);
  }
}

// Interactions
client.on(Events.InteractionCreate, async interaction => {
  const action = interaction.customId;
  const queue = ServerQueue.queueMap.get(interaction.guildId);

  switch (true) {
    case interaction.isChatInputCommand(): {
      if (!interaction.inGuild()) return;

      const command = interaction.client.commands.get(interaction.commandName);
      if (!command) return console.error(`[Not a command: ${interaction.commandName}.]`);

      try {
        await command.execute(interaction);
      } catch (error) {
        console.error(error);
        const response = { content: 'Error on command execution.', flags: MessageFlags.Ephemeral };
        if (interaction.deferred || interaction.replied) await interaction.followUp(response);
        else await interaction.reply(response);
      }

      break;
    }

    case interaction.isButton(): {
      const button = queue?.queue_message?.get_button(action);

      if (Components.queue_button_ids.includes(action)) {
        const voice_channel = interaction.member?.voice?.channel;
        if (!ServerQueue.check_user_queue(queue, voice_channel, interaction)) return;
        if (!queue) return interaction.reply({ content: 'Nothing is playing.', flags: MessageFlags.Ephemeral });
      }

      switch (action) {
        case 'pause': {
          const player_state = queue.player._state.status;
          if (player_state === voice.AudioPlayerStatus.Playing) {
            button.setStyle(ButtonStyle.Primary);
            queue.player.pause();
          } else if (player_state === voice.AudioPlayerStatus.Paused) {
            button.setStyle(ButtonStyle.Secondary);
            queue.player.unpause();
          }

          queue.update_queue(interaction);
          break;
        }

        case 'skip': {
          if (!queue.song?.radio) {
            if (queue.repeat === ServerQueue.repeat_off) queue.songs.shift();
            else if (queue.repeat === ServerQueue.repeat_all) queue.songs.push(queue.songs.shift());
          } else queue.songs.shift();

          queue.stream_song(interaction);
          break;
        }

        case 'stop': {
          queue.songs = [];
          queue.prepared_songs.clear();
          queue.player.unpause();
          queue.repeat = ServerQueue.repeat_off;
          queue.auto_queue = ServerQueue.auto_queue_off;
          Components.queue_button_ids.forEach(id => queue.queue_message.get_button(id).setStyle(ButtonStyle.Secondary));
          queue.stream_song(interaction);
          break;
        }

        case 'repeat': {
          switch (queue.repeat) {
            case ServerQueue.repeat_off: {
              button.setStyle(ButtonStyle.Primary);
              queue.repeat = ServerQueue.repeat_all;
              break;
            }

            case ServerQueue.repeat_all: {
              button.setStyle(ButtonStyle.Primary);
              queue.repeat = ServerQueue.repeat_single;
              break;
            }

            case ServerQueue.repeat_single: {
              button.setStyle(ButtonStyle.Secondary);
              queue.repeat = ServerQueue.repeat_off;
              break;
            }
          }

          queue.update_queue(interaction);
          break;
        }

        case 'shuffle': {
          if (!queue.songs.length) break;
          const [firstSong, ...otherSongs] = queue.songs;
          const shuffledSongs = otherSongs
            .map(value => ({ value, sort: Math.random() }))
            .sort((a, b) => a.sort - b.sort)
            .map(({ value }) => value);

          queue.songs = [firstSong, ...shuffledSongs];
          queue.reset_prepared_songs();
          queue.update_queue(interaction);
          break;
        }

        case 'radio': {
          interaction.reply({ components: [Components.stationRow], flags: MessageFlags.Ephemeral });
          break;
        }

        case 'download': {
          const download = interaction.client.commands.get('download');
          download.execute(interaction);
          break;
        }

        case 'recommend': {
          switch (queue.auto_queue) {
            case ServerQueue.auto_queue_off: {
              if (!queue.song) return interaction.reply({ content: 'No song to recommend from.', flags: MessageFlags.Ephemeral });
              if (queue.song.radio) return interaction.reply({ content: 'TBD', flags: MessageFlags.Ephemeral });

              button.setStyle(ButtonStyle.Primary);
              queue.auto_queue = ServerQueue.auto_queue_on;
              const options = await TrackFetcher.build_track_options(queue.song);

              const channel = await queue.channel;
              queue.auto_queue_message = await channel.send(options);
              if (!queue.fill_auto_queue(interaction)) queue.update_queue(interaction);
              break;
            }

            case ServerQueue.auto_queue_on: {
              button.setStyle(ButtonStyle.Secondary);
              queue.auto_queue = ServerQueue.auto_queue_off;

              queue.auto_queue_message.delete().catch(console.error);
              queue.auto_queue_message = null;
              queue.update_queue(interaction);
              break;
            }
          }

          break;
        }

        case 'refresh': {
          if (!queue.song) return interaction.reply({ content: 'No song to recommend from.', flags: MessageFlags.Ephemeral });
          if (queue.song.radio) return interaction.reply({ content: 'TBD', flags: MessageFlags.Ephemeral });

          const options = await TrackFetcher.build_track_options(queue.song);
          interaction.update(options);
          break;
        }

        default: {
          if (action.startsWith('track')) {
            const component = interaction.message.components.flatMap(r => r.components).find(c => c.data.custom_id == action);
            const disable_button = Components.ButtonFrom(component).setDisabled(true);

            const update_components = interaction.message.components.map(row => {
              return new ActionRowBuilder().setComponents(row.components.map(b => b.data.custom_id === action ? disable_button : b));
            });

            const track_id = action.replace('track-', '');
            const track_info = await TrackResolver.spotify_track(track_id);
            const result = ServerQueue.format_song(track_info);

            interaction.update({ components: update_components });
            ServerQueue.set_queue(interaction, result);
          }

          break;
        }
      }

      break;
    }

    case interaction.isStringSelectMenu(): {
      const voice_channel = interaction.member?.voice?.channel;
      if (!ServerQueue.check_user_queue(queue, voice_channel, interaction)) return;

      interaction.deferUpdate().catch(console.error);

      const [selected] = interaction.values;
      if (!selected) return;

      switch (action) {
        case 'station': {
          const station = interaction.component.options.find(r => r.value === selected);
          const result = ServerQueue.format_station(station);

          ServerQueue.set_queue(interaction, result);
          break;
        }
      }

      break;
    }

    default:
      break;
  }
});

// Connect / Disconnect
client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const queue = ServerQueue.queueMap.get(oldState.guild.id) ?? ServerQueue.queueMap.get(newState.guild.id)

  if (!queue) return;
  if (![oldState.channelId, newState.channelId].includes(queue.voice_channel.id)) return;

  const self = newState.id == process.env.clientId;
  const channel_change = oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId;
  const channel_leave = oldState.channelId && !newState.channelId;

  if (self) {
    if (channel_change) {
      queue.voice_channel = newState.channel;
      queue.setup_connection();
      queue.save();
    }

    if (channel_leave) queue.destroy();
  }

  if (!self) {
    if (channel_change || channel_leave) {
      const members = queue.voice_channel.members.filter(m => !m.user.bot).size;
      if (!members) queue.destroy();
    }
  }
});

// Message
client.on(Events.MessageCreate, async message => {
  if (message.author.bot) return;
  if (message.member.user.id === process.env.clientId) return;

  const guild = Components.guildMap.get(message.guildId);
  if (!guild || guild.channelId !== message.channelId) return;

  message.delete().catch(console.error);
  if (!message.content.trim().length) return;

  const queue = ServerQueue.queueMap.get(message.guildId);
  const voice_channel = message.member?.voice?.channel;
  if (!ServerQueue.check_user_queue(queue, voice_channel, message)) return;

  const permissions = voice_channel.permissionsFor(message.client.user);
  if (!permissions || !permissions.has(ServerQueue.connect_permissions))
    return message.channel.send(`<@${message.member.id}> Unable to enter/speak in voice.`).then(QueueMessage.delete_message_timeout);

  const reply = text => message.channel.send(`<@${message.member.id}> ${text}`).then(QueueMessage.delete_message_timeout);
  message.channel.sendTyping().catch(console.error);

  const start_time = Date.now();
  let tracks;
  try {
    tracks = await TrackResolver.resolve(message.content);
  } catch (error) {
    console.error(error);
    return reply('Could not load this link.');
  }

  if (!tracks) return reply('Invalid source provided.');
  if (!tracks.length) return reply('No results found.');
  console.log(`[Found: ${tracks.length} in ${((Date.now() - start_time) / 1000).toFixed(1)}s]`);

  const songs = tracks.map(track => ServerQueue.format_song(track));
  ServerQueue.set_queue(message, {}, songs);
});