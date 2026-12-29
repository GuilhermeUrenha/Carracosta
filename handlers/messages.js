const Components = require('../class/Components.class');
const QueueMessage = require('../class/QueueMessage.class');
const ServerQueue = require('../class/ServerQueue.class');
const Song = require('../class/Song.class');
const TrackResolver = require('../class/TrackResolver.class');

function reply(message, text) {
  return message.channel.send(`<@${message.member.id}> ${text}`).then(QueueMessage.delete_message_timeout);
}

module.exports = async function handle_message(message) {
  if (message.author.bot) return;

  const guild = Components.guildMap.get(message.guildId);
  if (!guild || guild.channelId !== message.channelId) return;

  message.delete().catch(console.error);
  if (!message.content.trim().length) return;

  const queue = ServerQueue.queueMap.get(message.guildId);
  const voice_channel = message.member?.voice?.channel;
  if (!ServerQueue.check_user_queue(queue, voice_channel, message)) return;

  const permissions = voice_channel.permissionsFor(message.client.user);
  if (!permissions?.has(ServerQueue.connect_permissions)) return reply(message, 'Unable to enter/speak in voice.');

  message.channel.sendTyping().catch(console.error);

  const start_time = Date.now();
  let tracks;
  try {
    tracks = await TrackResolver.resolve(message.content);
  } catch (error) {
    console.error(error);
    return reply(message, 'Could not load this link.');
  }

  if (!tracks) return reply(message, 'Invalid source provided.');
  if (!tracks.length) return reply(message, 'No results found.');
  console.log(`[Found: ${tracks.length} in ${((Date.now() - start_time) / 1000).toFixed(1)}s]`);

  ServerQueue.play_songs(message, tracks.map(track => Song.from_track(track)));
}
