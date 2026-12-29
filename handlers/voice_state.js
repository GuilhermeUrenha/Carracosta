const ServerQueue = require('../class/ServerQueue.class');

module.exports = function handle_voice_state(old_state, new_state) {
  const queue = ServerQueue.queueMap.get(new_state.guild.id);
  if (!queue) return;
  if (![old_state.channelId, new_state.channelId].includes(queue.voice_channel.id)) return;

  const has_left = old_state.channelId && old_state.channelId !== new_state.channelId;
  if (!has_left) return;

  const is_bot = new_state.id === process.env.clientId;

  if (is_bot) {
    if (!new_state.channelId) return queue.destroy();

    queue.voice_channel = new_state.channel;
    queue.setup_connection();
    queue.save();
    return;
  }

  const listeners = queue.voice_channel.members.filter(member => !member.user.bot);
  if (!listeners.size) queue.destroy();
}
