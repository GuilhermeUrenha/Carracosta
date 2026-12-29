const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config();

const Components = require('./class/Components.class');
const ServerQueue = require('./class/ServerQueue.class');
const QueueMessage = require('./class/QueueMessage.class');
const TrackResolver = require('./class/TrackResolver.class');
const MusicFolder = require('./class/MusicFolder.class');
const YtDlp = require('./class/YtDlp.class');
const Song = require('./class/Song.class');
const handle_button = require('./handlers/buttons');

const {
  Client,
  Collection,
  Events,
  GatewayIntentBits,
  ActivityType,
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
client.on(Events.InteractionCreate, interaction => {
  if (interaction.isChatInputCommand()) return handle_command(interaction);
  if (interaction.isButton()) return handle_button(interaction);
  if (interaction.isStringSelectMenu() && interaction.customId === 'station') return handle_station(interaction);
});

async function handle_command(interaction) {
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
}

function handle_station(interaction) {
  const queue = ServerQueue.queueMap.get(interaction.guildId);
  const voice_channel = interaction.member?.voice?.channel;
  if (!ServerQueue.check_user_queue(queue, voice_channel, interaction)) return;

  interaction.deferUpdate().catch(console.error);

  const [selected] = interaction.values;
  const station = interaction.component.options.find(({ value }) => value === selected);
  if (station) ServerQueue.play_radio(interaction, Song.from_station(station));
}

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

  const songs = tracks.map(track => Song.from_track(track));
  ServerQueue.play_songs(message, songs);
});