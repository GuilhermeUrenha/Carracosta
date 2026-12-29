const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config();

const Components = require('./class/Components.class');
const ServerQueue = require('./class/ServerQueue.class');
const QueueMessage = require('./class/QueueMessage.class');
const MusicFolder = require('./class/MusicFolder.class');
const YtDlp = require('./class/YtDlp.class');
const Song = require('./class/Song.class');
const handle_button = require('./handlers/buttons');
const handle_message = require('./handlers/messages');
const handle_voice_state = require('./handlers/voice_state');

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

client.on(Events.VoiceStateUpdate, handle_voice_state);
client.on(Events.MessageCreate, handle_message);
